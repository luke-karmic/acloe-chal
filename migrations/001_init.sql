-- Orders, the webhook audit trail and the morning review list.

CREATE TABLE orders (
  id            uuid PRIMARY KEY,
  customer_name text NOT NULL CHECK (length(customer_name) BETWEEN 1 AND 200),
  email         text NOT NULL,
  -- Whole pence. Never a float: 19.99 must equal 1999.
  amount_pence  integer NOT NULL CHECK (amount_pence > 0),
  currency      text NOT NULL CHECK (currency IN ('GBP', 'EUR')),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
  paid_event_id text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  paid_at       timestamptz
);

-- One row per checkout tap. The primary key is what makes two taps at the
-- same instant produce one order: the second insert waits, then conflicts.
CREATE TABLE idempotency_keys (
  key          text PRIMARY KEY,
  request_hash text NOT NULL,
  order_id     uuid NOT NULL REFERENCES orders (id) DEFERRABLE INITIALLY DEFERRED,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- Every event we accepted, once. The primary key is the duplicate check.
CREATE TABLE webhook_events (
  event_id    text PRIMARY KEY,
  type        text NOT NULL,
  order_ref   text,
  created     bigint NOT NULL,
  outcome     text NOT NULL,
  raw_payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

-- What Dele looks at each morning. No email in here, on purpose.
CREATE TABLE review_items (
  id          bigserial PRIMARY KEY,
  event_id    text NOT NULL REFERENCES webhook_events (event_id),
  order_id    uuid REFERENCES orders (id),
  reason      text NOT NULL,
  detail      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

CREATE INDEX review_items_open ON review_items (created_at DESC) WHERE resolved_at IS NULL;
