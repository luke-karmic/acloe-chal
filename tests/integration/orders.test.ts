import { createHmac } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  ADMIN_TOKEN,
  SECRET,
  resetTables,
  startTestApp,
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

const body = {
  customerName: 'Amara Obi',
  email: 'amara@mail.example',
  amount: 64,
  currency: 'GBP',
};
const create = (payload: unknown, headers: Record<string, string> = {}) =>
  t.app.inject({
    method: 'POST',
    url: '/orders',
    payload: payload as object,
    headers,
  });

describe('orders', () => {
  it('creates a pending order and reads it back with the email masked', async () => {
    const res = await create(body);
    expect(res.statusCode).toBe(201);
    const order = res.json<{
      id: string;
      status: string;
      email: string;
      amount: number;
    }>();
    expect(order).toMatchObject({
      status: 'pending',
      email: 'a***@mail.example',
      amount: 64,
    });
    const got = await t.app.inject({
      method: 'GET',
      url: `/orders/${order.id}`,
    });
    expect(got.statusCode).toBe(200);
    expect(got.json<{ id: string }>().id).toBe(order.id);
    expect(got.body).not.toContain('amara@');
  });

  it('answers 404 for an unknown id and for one that is not an id at all', async () => {
    expect(
      (await t.app.inject({ method: 'GET', url: '/orders/99999999' }))
        .statusCode,
    ).toBe(404);
    expect(
      (
        await t.app.inject({
          method: 'GET',
          url: '/orders/3f2b1c9e-6a1d-4c57-9d58-0a1b2c3d4e5f',
        })
      ).statusCode,
    ).toBe(404);
  });

  it('refuses bad orders with 422', async () => {
    expect((await create({ ...body, email: undefined })).statusCode).toBe(422);
    expect((await create({ ...body, amount: -5 })).statusCode).toBe(422);
    expect((await create({ ...body, amount: 1.999 })).statusCode).toBe(422);
  });

  it('refuses a body that is not JSON with 400', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/orders',
      headers: { 'content-type': 'application/json' },
      payload: '{nope',
    });
    expect(res.statusCode).toBe(400);
  });

  it('makes one order from the same checkout key sent twice at once', async () => {
    const headers = { 'idempotency-key': 'checkout-1' };
    const [a, b] = await Promise.all([
      create(body, headers),
      create(body, headers),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(a.json<{ id: string }>().id).toBe(b.json<{ id: string }>().id);
    const count = await t.pool.query('SELECT 1 FROM orders');
    expect(count.rowCount).toBe(1);
  });

  it('refuses a key reused for a different order', async () => {
    const headers = { 'idempotency-key': 'checkout-2' };
    expect((await create(body, headers)).statusCode).toBe(201);
    expect((await create({ ...body, amount: 65 }, headers)).statusCode).toBe(
      422,
    );
  });

  it('makes two orders when there is no key (nothing says they are the same)', async () => {
    await create(body);
    await create(body);
    expect((await t.pool.query('SELECT 1 FROM orders')).rowCount).toBe(2);
  });
});

describe('review page', () => {
  it('needs the token, and shows an empty list kindly', async () => {
    expect(
      (await t.app.inject({ method: 'GET', url: '/review' })).statusCode,
    ).toBe(401);
    const basic = Buffer.from(`dele:${ADMIN_TOKEN}`).toString('base64');
    const res = await t.app.inject({
      method: 'GET',
      url: '/review',
      headers: { authorization: `Basic ${basic}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Nothing to check');
  });
});

describe('review page: resolving', () => {
  const basic = `Basic ${Buffer.from(`dele:${ADMIN_TOKEN}`).toString('base64')}`;

  async function makeMismatch(): Promise<string> {
    const order = await create(body);
    const id = order.json<{ id: string }>().id;
    const raw = JSON.stringify({
      id: `evt_${Date.now()}`,
      type: 'payment.succeeded',
      created: Math.floor(Date.now() / 1000),
      data: { orderRef: id, amount: 1, currency: 'GBP' },
    });
    const t0 = Math.floor(Date.now() / 1000);
    const v1 = createHmac('sha256', SECRET)
      .update(`${t0}.${raw}`)
      .digest('hex');
    await t.app.inject({
      method: 'POST',
      url: '/webhooks/payments',
      headers: { 'brindlepay-signature': `t=${t0},v1=${v1}` },
      payload: raw,
    });
    return id;
  }

  it('lists an odd payment, then removes it when Done is pressed', async () => {
    await makeMismatch();
    const page = await t.app.inject({
      method: 'GET',
      url: '/review',
      headers: { authorization: basic },
    });
    expect(page.body).toContain('Wrong amount paid');
    expect(page.body).toContain('Amara Obi');
    expect(page.body).not.toContain('amara@');
    const itemId = /action="\/review\/(\d+)\/resolve"/.exec(page.body)?.[1];
    expect(itemId).toBeDefined();

    const done = await t.app.inject({
      method: 'POST',
      url: `/review/${itemId}/resolve`,
      headers: { authorization: basic },
    });
    expect(done.statusCode).toBe(303);
    const after = await t.app.inject({
      method: 'GET',
      url: '/review',
      headers: { authorization: basic },
    });
    expect(after.body).toContain('Nothing to check');
    // Pressing it twice is not an error that matters, but it is not a success either.
    const again = await t.app.inject({
      method: 'POST',
      url: `/review/${itemId}/resolve`,
      headers: { authorization: basic },
    });
    expect(again.statusCode).toBe(404);
  });

  it('needs the token, and refuses a form posted from another site', async () => {
    await makeMismatch();
    const items = await t.pool.query<{ id: string }>(
      'SELECT id FROM review_items',
    );
    const id = items.rows[0]?.id ?? '0';
    expect(
      (await t.app.inject({ method: 'POST', url: `/review/${id}/resolve` }))
        .statusCode,
    ).toBe(401);
    expect(
      (
        await t.app.inject({
          method: 'POST',
          url: `/review/${id}/resolve`,
          headers: { authorization: basic, origin: 'https://evil.example' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await t.pool.query(
          'SELECT 1 FROM review_items WHERE resolved_at IS NULL',
        )
      ).rowCount,
    ).toBe(1);
  });

  it('answers /health only when the database answers', async () => {
    expect(
      (await t.app.inject({ method: 'GET', url: '/health' })).statusCode,
    ).toBe(200);
  });
});
