# Review: "add the payment webhook" (Kwesi, `kwesi/webhook`)

Kwesi, thank you for getting this open, and for a first version that already has the right shape:
check the signature, record the event, update the order. Most of what is below is about the
difference between "works with the sample event" and "works at 2:20 on a busy Monday". I have ranked
the five that matter most, and said which ones I would not merge without. Each one has the why, so
you can spot the next one yourself.

**Verdict: do not merge yet.** All five block, and number 1 and 2 are the ones that lose money.

---

## 1. The event is marked "seen" before it is handled, and nothing is atomic (blocks)

```ts
await pool.query('INSERT INTO webhook_events (event_id) VALUES ($1)', [event.id])
// ...then look up the order and update it
```

If anything after the insert fails (the order is not found, the database blips, the server restarts
mid-deploy), the event is already stored. Brindlepay retries, we answer `409 duplicate`, and the
payment is never applied. The customer has paid; the order stays pending for ever. That is almost
exactly the "paid, still pending" Hannah described.

Three more problems in the same lines: the check (`SELECT`) and the `INSERT` are separate, so two
deliveries at once both pass the check; `409` is not a 2xx, so Brindlepay treats a harmless
duplicate as a failed delivery and keeps retrying for a day; and the order update is a separate
statement from both.

**Fix:** one transaction. `INSERT ... ON CONFLICT (event_id) DO NOTHING` and look at whether a row
was inserted; if not, it is a duplicate, answer **200**. Do the order update in the same transaction
and lock the row (`SELECT ... FOR UPDATE`). If anything throws, everything rolls back, so the
retry gets a clean second go.
**Rule to remember:** a webhook handler must be safe to run twice, and safe to crash halfway.

## 2. Money is compared with floats, and every mismatch or missing order is silent (blocks)

```ts
if (parseFloat(order.amount) * 100 == event.data.amount) {
```

`19.99 * 100` is `1998.9999999999998`, so a correct payment for £19.99 is quietly ignored, and
the handler still answers 200, so Brindlepay stops retrying. Nobody is told. Store pence as an
integer and compare integers (and the currency).

And when the amounts really do differ, the code does the same: nothing, then 200. Never marking an
order paid on a wrong amount is right (Hannah asked for exactly that), but it has to leave a trace:
write it somewhere a person looks (a review table), and log it.

Separately, `order` is `undefined` when the order does not exist, so `order.amount` throws a
`TypeError`: a 500, and with #1, a lost event. Check for `undefined` first.
**Rule to remember:** never use floating point for money, and never end a branch with "do nothing,
return 200" without leaving a record.

## 3. The signature check is built on the wrong bytes and trusts the header (blocks)

```ts
const [tPart, vPart] = (req.headers['brindlepay-signature'] as string).split(',')
...
.update(`${t}.${JSON.stringify(req.body)}`)
if (sig !== expected) ...
```

- **It signs a re-created body.** `express.json()` parses the body, then `JSON.stringify` writes it
  again. The signature covers the exact bytes Brindlepay sent. A different space or key order and a
  genuine payment is rejected. Use `express.raw({ type: '*/*' })` on this route and verify the
  `Buffer` first, parse after.
- **A missing or odd header crashes it.** With no header, `.split` throws on `undefined`; with a
  header in another order, `vPart` is wrong. Anyone can send that. Parse the header by key name, and
  answer 401 on anything malformed.
- **`!==` on secrets** stops at the first different character, which leaks timing. Use
  `crypto.timingSafeEqual` (on equal-length buffers).
- **Only the first `v1` is read.** During a secret rotation the header holds two; accept either.

## 4. SQL built from the request (blocks)

```ts
`SELECT id FROM webhook_events WHERE event_id = '${event.id}'`
```

`event.id` comes from the body. An id like `x' OR '1'='1` changes the query. The signature check
sits in front, but defence should not depend on one wall, and the secret has a default in the code
(`|| 'whsec_challenge_secret'`) that is in the repository history. Two lines below, the same file
already does it properly with `$1`. Use `$1` everywhere, with no exceptions.
**Rule to remember:** a value from outside never goes into the text of a query.

## 5. The age check is wrong in two directions (blocks)

```ts
if (Math.abs(Date.now() / 1000 - t) > 300000) return res.status(400).send('too old')
```

`Date.now() / 1000` is seconds, and 300000 is about 83 hours, not 5 minutes, so as written it checks
almost nothing. Correcting it to 300 looks like the fix, but it would recreate Monday's outage:
Brindlepay retries with the original header for 24 hours, so every genuine retry after the fourth
minute would be refused (the platform log shows order 1057, £240, lost this way). The age rule is
meant to stop replays, and the event id already does that. Allow signed requests up to about 25
hours old, and refuse the future.
Also, a refused signature or timestamp should be 401 (a 400 reads as "your request was malformed").

---

## Smaller things (not in the top five)

- `console.log('webhook', JSON.stringify(req.body))` writes every customer's data to the log on
  every call. Log the event id and the outcome.
- No migration for `webhook_events`: on any machine but yours every webhook is a 500. This alone
  stops a merge, but it is quick to fix, so I ranked the logic.
- `SELECT * FROM orders` reads every column to use two. Name the columns you need.
- "Tests to follow" is the habit I would change. For code that moves money, the test is what shows
  it works on the bad day. Start with: the same event twice, an event for an unknown order, a wrong
  amount, a wrong signature, and a body with different spacing.
- Unknown event types (`refund.created`, anything new) are stored and answered 200 here, which is
  right. Keep that.

Nothing here is a comment on you: every item above is something I have written myself. Happy to
pair on #1 and #3, which is where the learning is.
