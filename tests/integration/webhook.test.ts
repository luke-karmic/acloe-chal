import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  ADMIN_TOKEN,
  eventBody,
  eventId,
  makeOrder,
  resetTables,
  signed,
  startTestApp,
  statusOf,
} from '@tests/integration/helpers';
import type { TestApp } from '@tests/integration/helpers';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  await resetTables(t.pool);
});

const post = (raw: string, headers: Record<string, string>) =>
  t.app.inject({
    method: 'POST',
    url: '/webhooks/payments',
    headers: { 'content-type': 'application/json', ...headers },
    payload: raw,
  });
const now = (): number => Math.floor(Date.now() / 1000);

describe('POST /webhooks/payments', () => {
  it('marks the order paid on a correctly signed payment.succeeded', async () => {
    const id = await makeOrder(t.app, 24.5);
    const raw = eventBody('payment.succeeded', id, 2450);
    const res = await post(raw, signed(raw));
    expect(res.statusCode).toBe(200);
    expect(await statusOf(t.app, id)).toBe('paid');
  });

  it('refuses a wrong signature with 401 and leaves the order pending', async () => {
    const id = await makeOrder(t.app, 12);
    const raw = eventBody('payment.succeeded', id, 1200);
    const res = await post(raw, signed(raw, now(), 'whsec_wrong_secret'));
    expect(res.statusCode).toBe(401);
    expect(await statusOf(t.app, id)).toBe('pending');
  });

  it('refuses a missing or garbled signature without crashing', async () => {
    const id = await makeOrder(t.app, 12);
    const raw = eventBody('payment.succeeded', id, 1200);
    expect((await post(raw, {})).statusCode).toBe(401);
    expect(
      (await post(raw, { 'brindlepay-signature': 'v1=,t=' })).statusCode,
    ).toBe(401);
    expect(await statusOf(t.app, id)).toBe('pending');
  });

  it('verifies the raw bytes: spaces and a different key order still pay', async () => {
    const id = await makeOrder(t.app, 31);
    const raw = `{ "data": { "currency": "GBP", "amount": 3100, "orderRef": "${id}" },\n  "created": ${now()}, "type": "payment.succeeded", "id": "${eventId()}" }`;
    expect((await post(raw, signed(raw))).statusCode).toBe(200);
    expect(await statusOf(t.app, id)).toBe('paid');
  });

  it('answers 200 to a duplicate and applies it once', async () => {
    const id = await makeOrder(t.app, 58);
    const raw = eventBody('payment.succeeded', id, 5800);
    const headers = signed(raw);
    const [a, b] = await Promise.all([post(raw, headers), post(raw, headers)]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    const outcomes = [
      a.json<{ outcome: string }>().outcome,
      b.json<{ outcome: string }>().outcome,
    ].sort();
    expect(outcomes).toEqual(['duplicate', 'paid']);
    const rows = await t.pool.query('SELECT 1 FROM webhook_events');
    expect(rows.rowCount).toBe(1);
  });

  it('pays a genuine retry signed 2 hours ago, but not one older than 25 hours', async () => {
    const id = await makeOrder(t.app, 45);
    const old = now() - 2 * 3600;
    const raw = eventBody('payment.succeeded', id, 4500, { created: old });
    expect((await post(raw, signed(raw, old))).statusCode).toBe(200);
    expect(await statusOf(t.app, id)).toBe('paid');

    const id2 = await makeOrder(t.app, 45);
    const ancient = now() - 26 * 3600;
    const raw2 = eventBody('payment.succeeded', id2, 4500, {
      created: ancient,
    });
    expect((await post(raw2, signed(raw2, ancient))).statusCode).toBe(401);
    expect(await statusOf(t.app, id2)).toBe('pending');
  });

  it('does not mark paid when the amount differs, and puts it on the review list', async () => {
    const id = await makeOrder(t.app, 58);
    const raw = eventBody('payment.succeeded', id, 6000);
    const res = await post(raw, signed(raw));
    expect(res.statusCode).toBe(200);
    expect(await statusOf(t.app, id)).toBe('pending');

    const review = await t.app.inject({
      method: 'GET',
      url: '/review?format=json',
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    const items = review.json<Array<{ reason: string; orderId: string }>>();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ reason: 'amount_mismatch', orderId: id });
    expect(JSON.stringify(items)).not.toContain('test.customer');
  });

  it('never lets a late failed event undo a payment', async () => {
    const id = await makeOrder(t.app, 120);
    const paidAt = now();
    const ok = eventBody('payment.succeeded', id, 12000, { created: paidAt });
    const failed = eventBody('payment.failed', id, 12000, {
      created: paidAt - 30,
    });
    expect((await post(ok, signed(ok))).statusCode).toBe(200);
    expect((await post(failed, signed(failed))).statusCode).toBe(200);
    expect(await statusOf(t.app, id)).toBe('paid');
  });

  it('flags a second payment under a new event id for an order already paid', async () => {
    const id = await makeOrder(t.app, 20);
    for (let i = 0; i < 2; i++) {
      const raw = eventBody('payment.succeeded', id, 2000);
      expect((await post(raw, signed(raw))).statusCode).toBe(200);
    }
    const open = await t.pool.query<{ reason: string }>(
      'SELECT reason FROM review_items',
    );
    expect(open.rows).toEqual([{ reason: 'second_payment' }]);
  });

  it('acknowledges but does not act on a payment for an unknown order, a refund, or a new type', async () => {
    const unknown = eventBody('payment.succeeded', 'unknown-99999999', 5000);
    const refund = eventBody(
      'refund.created',
      await makeOrder(t.app, 40),
      4000,
    );
    const other = eventBody('payment.disputed', 'x', 4000);
    for (const raw of [unknown, refund, other]) {
      expect((await post(raw, signed(raw))).statusCode).toBe(200);
    }
    const reasons = await t.pool.query<{ reason: string }>(
      'SELECT reason FROM review_items ORDER BY id',
    );
    expect(reasons.rows.map((r) => r.reason)).toEqual([
      'unknown_order',
      'refund',
    ]);
  });

  it('returns 400 for a signed body that is not JSON, and keeps serving', async () => {
    const raw = '{"id": "evt_broken';
    expect((await post(raw, signed(raw))).statusCode).toBe(400);
    expect(
      (await t.app.inject({ method: 'GET', url: '/health' })).statusCode,
    ).toBe(200);
  });

  it('applies two different events for one order once, and flags the second as a possible double charge', async () => {
    const id = await makeOrder(t.app, 33);
    const [a, b] = [
      eventBody('payment.succeeded', id, 3300),
      eventBody('payment.succeeded', id, 3300),
    ];
    const [ra, rb] = await Promise.all([
      post(a, signed(a)),
      post(b, signed(b)),
    ]);
    expect([ra.statusCode, rb.statusCode]).toEqual([200, 200]);
    const outcomes = [
      ra.json<{ outcome: string }>().outcome,
      rb.json<{ outcome: string }>().outcome,
    ].sort();
    expect(outcomes).toEqual(['paid', 'second_payment']);
    expect(await statusOf(t.app, id)).toBe('paid');
  });

  it('loses nothing when the database fails halfway: the event is not stored, and the retry works', async () => {
    const id = await makeOrder(t.app, 58);
    const raw = eventBody('payment.succeeded', id, 5800);
    // A trigger that makes the order update fail, after the event row is written.
    await t.pool.query(`
      CREATE OR REPLACE FUNCTION fail_update() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'simulated crash'; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER fail_update BEFORE UPDATE ON orders
        FOR EACH ROW EXECUTE FUNCTION fail_update();`);
    try {
      const res = await post(raw, signed(raw));
      expect(res.statusCode).toBe(500);
      expect(res.body).not.toContain('simulated');
      expect(
        (await t.pool.query('SELECT 1 FROM webhook_events')).rowCount,
      ).toBe(0);
      expect(await statusOf(t.app, id)).toBe('pending');
    } finally {
      await t.pool.query('DROP TRIGGER fail_update ON orders');
    }
    // Brindlepay retries the same request: now it goes through.
    expect((await post(raw, signed(raw))).statusCode).toBe(200);
    expect(await statusOf(t.app, id)).toBe('paid');
  });

  it('accepts a delivery with no content-type header', async () => {
    const id = await makeOrder(t.app, 9);
    const raw = eventBody('payment.succeeded', id, 900);
    const res = await t.app.inject({
      method: 'POST',
      url: '/webhooks/payments',
      headers: signed(raw),
      payload: raw,
    });
    expect(res.statusCode).toBe(200);
    expect(await statusOf(t.app, id)).toBe('paid');
  });

  it('refuses an event with the right signature but a payment with no amount', async () => {
    const raw = JSON.stringify({
      id: eventId(),
      type: 'payment.succeeded',
      created: now(),
      data: { orderRef: 'x', currency: 'GBP' },
    });
    expect((await post(raw, signed(raw))).statusCode).toBe(400);
  });
});
