import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  ADMIN_TOKEN,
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
