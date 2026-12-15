# Decisions

What `node check/check.js http://localhost:3000 --real` showed, what I decided, and why. Ordered by
how much money is at stake, not by letter. Run on 15 December 2026 against this code.

```
A. The same event delivered twice                   first 200, second 200, order is paid
B. An event with spaces and another key order       200, order is paid
C. An order of 19.99 paid with 1999 pence           200, order is paid
D. A retry signed 6 minutes ago                     200, order is paid
E. A retry signed 2 hours ago                       200, order is paid
F. A failed event from before the success, late     success 200, failed 200, order is paid
G. 6000 pence paid for an order of 58.00            200, order is pending
H. A payment for an order that does not exist       200
I. Two signatures, the second one right             200, order is paid
J. A refund, then a type not in the notes           refund 200, unknown type 200, order is pending
K. The same checkout sent twice at once             answers 201 and 201, one order id (one order)
L. No signature, a broken body, a garbled header    401, 400, 401; afterwards GET /orders answers 200
```

## The one finding that matters most

**Brindlepay's two rules contradict each other, and Monday's log shows the cost.** The docs say
reject any request more than 5 minutes from our clock, and also say a retry re-sends the original
request "unchanged, including its original `Brindlepay-Signature` header". So every genuine retry
after the fourth minute fails the 5 minute rule. That is what happened to order 1057 (£240): two
503s during the 14:20 deploy, then "rejected: timestamp is 6 minutes old", 36 minutes, 2 hours. The
customer paid; we threw away the proof. Cases D and E are this.

**Decision:** a correctly signed request is accepted up to **25 hours** old (24 hours of retries
plus an hour of slack), and refused beyond that or more than 5 minutes in the future. The 5 minute
rule exists to stop someone replaying a captured request. Here the replay defence is the event id
(each id is applied once, forever) plus the amount check, which is stronger and does not punish
retries. Cost: a captured request stays replayable for 25 hours, but a replay does nothing:
the event id is already stored, and it cannot change an amount.

## The ones that could cost money

**G. 6000 pence paid for a 58.00 order.** Not marked paid. The order stays pending, the answer is
200, and the case goes on a review list. Why not paid: Hannah said "never mark something paid when
it is not; I would rather a person checks". Why 200 and not an error: Brindlepay would retry the
same event for a day and get the same answer. Underpayments and overpayments are treated alike.
Monday's log (order 1061) shows the old behaviour: "200 recorded", visible only in a log nobody
reads. Now it is on a page Dele can open.

**C. 19.99 paid with 1999 pence.** Money is whole pence from the moment it enters the system
(`19.99` becomes `1999` on the way in; the database column is an integer). In floating point
`19.99 * 100` is `1998.9999999999998`, which does not equal 1999, so a naive handler ignores a
correct payment forever. Amounts with more than 2 decimals are refused (422), not rounded.

**A. Duplicate event.** 200 both times, applied once. The event id is the primary key of
`webhook_events`, inserted in the same transaction as the order update, so a crash cannot leave
"seen but not applied", and two deliveries at the same instant cannot both apply (the second waits,
then finds the row). The test sends both at once.

**F. A failed event arriving after the success.** An order that is paid is never moved backwards by
any event. Failed events are stored and acknowledged and change nothing: a pending order simply
stays pending so the customer can pay again. I do not use `created` to order events; "paid is final"
is simpler and does not depend on clocks.

**A second `payment.succeeded` for an order already paid** (a different event id) is not in the
check, but it is a possible double charge: it is not applied and goes on the review list.

**K. Double tap on Pay.** The checkout sends an `Idempotency-Key`; the same key returns the same
order, with the same 201, even when two requests arrive together (a unique key in Postgres: the second
insert waits for the first, then reads its order). The same key with a different order is a client
bug and answers 422. Without a key nothing says two requests are the same customer tapping twice
(a person may genuinely buy the same £12 item twice), so two orders are made. **This needs the
checkout to send the key; I cannot do that from here.** See the questions.

## The ones that could cost a shop an order

**H. Payment for an order that does not exist** and **J. refund / unknown type.** All answered 200,
because retrying changes nothing. An unknown order and a refund go on the review list (a payment
with nowhere to go is exactly what Dele should see); an unknown type (`payment.disputed`) is stored
whole in `webhook_events` and ignored. Refunds: the notes say "handled by hand", so I only make sure
a person sees it.

**B. Reformatted body.** The signature is checked on the exact bytes received, before parsing.
Re-serialising parsed JSON (the obvious approach) changes spaces and key order and fails valid
requests.

**I. Two signatures.** Either may match (secret rotation). Every candidate is compared in constant
time, with no early exit.

**If the database is slow or down.** Every query has a 4 second limit and waiting for a connection
gives up after 3, so we answer with a fast 500 inside Brindlepay's 5 seconds. Brindlepay retries a 500;
because nothing is stored until the whole transaction commits, the retry is a clean second try
(there is a test that makes the update fail halfway). `GET /health` checks the database too, so a
monitor can tell "up" from "answering but useless".

**L. Rubbish.** No or garbled signature: 401. A correctly signed body that is not JSON, or a payment
event with no amount: 400 (we understood it and it can never work; retrying will not help). The
server stays up: the check ends with a GET that answers 200. No stack trace ever leaves the API.

## For Dele and Hannah

- **`GET /review`** is a plain page of everything odd: wrong amounts, payments for unknown orders,
  possible double charges, refunds. What happened in a sentence, the customer's name, the order.
  Sign in from a browser with any user name and the `ADMIN_TOKEN` as the password. `?format=json`
  gives the same list. **Done** removes an item once Dele has dealt with it. Nothing on the page
  changes an order or moves money: Dele decides, then presses Done. Because a browser re-sends saved
  sign-in details to any form, the Done route refuses a request whose `Origin` is another site.
- **Emails are private.** The API shows `a***@mail.example`, never the full address; the review page
  has no email; the log has none (Fastify logs method, path and status, never bodies); stored events
  contain only what Brindlepay sends (no email). The full address is stored once, in `orders`,
  because the shop needs it to contact the customer; nothing reads it back out yet.
- **Order ids are random UUIDs.** Sequential ids (1057, 1058) let anyone walk `GET /orders/1`,
  `/2`, `/3` and read names and amounts. Brindlepay's `orderRef` carries the id back unchanged.

## How it holds up

`pnpm load 2000 50`: 2,000 customers, each with an order, a signed payment sent twice, and a read-back,
8,000 requests in 1.6 s on a laptop (4,900 requests/s, p99 27 ms, slowest 79 ms). Every order was
paid exactly once and no duplicate event was stored twice. That is nowhere near the limit, so I did
not add a queue. Not tested: a real network, a smaller server, a restart mid-delivery.

## What I left out, and why

| Left out | Why |
|---|---|
| Catching up from `GET /v1/payments?since=` after downtime | Retries for 24 hours cover most outages, and I cannot call the real service. This is the real fix for an outage longer than a day, and the next thing to build |
| Who resolved an item, and notes on it | Done is a plain button with no user names. Add both once there is more than one person |
| Authentication on `GET /orders/:id` | There is no login in the brief. Unguessable ids and a masked email limit the harm; real auth belongs with the shops' login |
| Rate limiting, request IDs, alerts when the list is not empty | One small server and one afternoon. Alerting Dele is more useful than rate limiting |
| Refund handling, partial payments, multiple payments per order | Brindlepay said refunds are by hand; I made sure a person is told |
| Euros | Currency is stored on every order and compared on every payment, so Dublin means one new entry in `SUPPORTED_CURRENCIES`. Amounts in other currencies (zero-decimal, three-decimal) need their own rules |
| Expiring old pending orders | A business rule I should not invent |
| Queueing webhooks for later | The work is one small transaction, well inside Brindlepay's 5 seconds. A queue is one more thing to run on one small server |

## What I would ask the people at Kerbwise

1. **Hannah:** what should happen when a customer pays the wrong amount: refund, top up, or accept?
   I leave the order pending until someone decides.
2. **Hannah / the checkout team:** can the checkout send an `Idempotency-Key` (a random value made
   when the Pay screen opens, resent on every tap)? Without it, double taps still make two orders, as
   orders 1057 and 1058 did on Monday.
3. **Tomasz:** your order ids on Monday were numbers (1057). Must existing ids be kept? I chose UUIDs
   for a new service; if not, orders can be numbered with the id hidden from the outside.
4. **Dele:** is a list the right shape, or does he need an email or a daily summary? Which cases does
   he want to be told about the moment they happen?
5. **Brindlepay (via Hannah):** does a retry really carry the original timestamp (the docs say so,
   the log agrees)? Is 24 hours exact? Are there events for chargebacks coming, and what is in them?
6. **Tomasz:** is anything else in the platform marking orders paid by hand? A person and the webhook
   could both act on one order.
7. **Hannah:** how long may an order stay pending before the shop is told? Monday's customer waited
   from 14:20 to the evening with nobody noticing.
