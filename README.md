# Kerbwise orders API

The orders API and Brindlepay payment webhook from the Kerbwise brief: **Node.js, TypeScript,
PostgreSQL**. A customer's checkout makes a pending order; when Brindlepay says the card payment
worked, the order becomes paid on its own, and anything odd goes on a page a non-developer can read.

**The ideas that shape everything:** an order is paid only when the money matches to the penny, and
nothing ever un-pays it. Anything else goes to a person, not into a log. Money is whole pence from
the moment it enters. Every webhook is safe to run twice and safe to crash halfway.

| Read next | For |
|---|---|
| [`DECISIONS.md`](DECISIONS.md) | Step 2: what the busy-day check showed, what I decided and why, what I left out, what I would ask Kerbwise |
| [`REVIEW.md`](REVIEW.md) | Step 3: the review of Kwesi's pull request |
| [`REPLY.md`](REPLY.md) | Step 3: the email to Hannah |

## Run it

| Tool | Version | Why |
|---|---|---|
| Node | 22.12 or later (`.nvmrc` pins 22.23.3) | |
| pnpm | 10 | |
| Docker | any | Postgres, from `docker-compose.yml` |

```bash
corepack enable                   # once, if `pnpm` is not installed (ships with Node)
pnpm install
cp .env.example .env.local        # the webhook secret and a review-page password
docker compose up -d --wait       # Postgres on localhost:5433
pnpm migrate                      # creates the tables
pnpm start                        # http://localhost:3000
```

No pnpm? `npm install`, then `npm run migrate` and `npm start` work the same (the scripts are plain
`tsx` commands). Dele's page: <http://localhost:3000/review> (any user name, password `change-me`).

In another terminal, with the challenge's `check.js` (a copy is in `check/`, unchanged):

```bash
node check/check.js http://localhost:3000          # Step 1: 5 of 5 passed
node check/check.js http://localhost:3000 --real   # Step 2: what the live system sends
# or: pnpm check, pnpm check:real
```

Postgres is on **5433**, not 5432, so it does not collide with one you already run. To use another
database, set `DATABASE_URL`.

| Command | What it does |
|---|---|
| `pnpm verify` | Format, lint, types, 53 unit tests |
| `pnpm test:integration` | 26 tests against real Postgres, in a database of their own (`kerbwise_test`) |
| `pnpm migrate` | Applies `migrations/*.sql`, once each |
| `pnpm load [orders] [concurrency]` | Creates orders, pays each by signed webhook sent twice, then checks every order is paid exactly once |

## The API

| Route | Does |
|---|---|
| `POST /orders` | `{ customerName, email, amount, currency: "GBP" }` (amount in pounds, 2 decimals at most) makes a `pending` order: 201. Bad input: 422. Optional `Idempotency-Key` header: the same key always returns the same order |
| `GET /orders/:id` | The order, with the email masked (`a***@mail.example`), or 404 |
| `POST /webhooks/payments` | Brindlepay's events. 401 for a bad or missing signature; 400 for a body that can never work; 200 for everything understood, including odd cases that need a person |
| `GET /review` | Dele's page: payments to check, with a **Done** button on each. Any user name, `ADMIN_TOKEN` as password (or `Authorization: Bearer`). `?format=json` for the same list |
| `POST /review/:id/resolve` | What Done does. Same sign-in; refuses a form from another site |
| `GET /health` | 200 only if the database answers (503 otherwise) |

## How a payment is handled

| Step | What happens |
|---|---|
| 1 Signature | HMAC-SHA256 over `t.` plus the **raw bytes**, constant-time, either of two `v1` values. Accepted up to 25 hours old (Brindlepay retries with the original header for 24) |
| 2 One transaction | The event id is stored (primary key) and the order row locked and updated together, so a repeat is a no-op and a crash loses nothing |
| 3 Rule | Amount and currency equal to the order's, in pence: paid. Different: left pending and put on the review list. Unknown order, second payment, refund: on the list. Failed or unknown type: stored, nothing changes |
| 4 Answer | 2xx for anything we understood, so Brindlepay stops retrying something a retry cannot fix |

**Code layout.** Layered folders, and ESLint fails the build if an import goes the wrong way:
`server` → `application` → `infrastructure` → `domain` → `config`. Settings are read only in
`src/config`. `src/domain` is pure (no database, no network) and holds the rules, so the rules are
tested without Postgres.

## Results

| Check | Result |
|---|---|
| `check.js`, Step 1 | **5 of 5 passed** (15 December 2026) |
| `check.js --real` | Output and my reading of every line: [`DECISIONS.md`](DECISIONS.md) |
| Unit tests | **53** passed: signatures (rotation, garbled headers, old and future timestamps, exact bytes), money, order validation, the payment rules |
| Integration tests | **26** passed. Webhook: paid, wrong or missing signature, spacing, a duplicate delivered at once, two different events for one order at once, old retry, wrong amount, late failed, second payment, unknown order, refund and new type, bad body, no content-type, **a database failure halfway (nothing stored, the retry then succeeds)**. Orders: create, read, 404, bad input, the same checkout key sent twice at once. Review page: sign-in, Done, wrong origin |
| `pnpm load 2000 50` | 2,000 customers, 8,000 requests, **4,900 requests/s, p99 27 ms, slowest 79 ms**, every order paid exactly once (each webhook sent twice). 2,000 orders is more than a busy December day for a shop-sized platform; Brindlepay's limit is 5 s |

Not measured: a real Brindlepay, a restart in the middle of a delivery (the rollback is tested; the
restart itself is not), load on a machine other than this laptop with Postgres in Docker.

## AI use

Built with Claude Code (Anthropic's CLI), in one session, to a plan I approved first. The
assistant wrote the code, tests and write-ups. What was checked rather than trusted: the 53 and 19
tests, `check.js` on the running server, and the review list the `--real` run produced (read through the API).
The decisions in `DECISIONS.md` are the ones I would defend in conversation; the reasoning for each is
in that file.

## What is here

`src/` code · `migrations/` schema · `tests/` · `check/` the challenge's own script, unchanged ·
`docker-compose.yml` · `.github/workflows/ci.yml` runs the same checks.
