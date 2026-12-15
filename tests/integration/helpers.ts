import { createHmac } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

import type { Config } from '@/config/env.server';
import { createPool } from '@/infrastructure/db';
import { migrate } from '@/infrastructure/migrate';
import { buildApp } from '@/server/app';

// Same Postgres as `docker compose up`, a database of its own so the tests
// never touch what a person is looking at.
const ADMIN_URL = 'postgres://kerbwise:kerbwise@localhost:5433/postgres';
const TEST_URL = ADMIN_URL.replace(/\/[^/]*$/, '/kerbwise_test');

export const SECRET = 'whsec_challenge_secret';
export const ADMIN_TOKEN = 'test-admin-token';

export interface TestApp {
  app: FastifyInstance;
  pool: pg.Pool;
  close: () => Promise<void>;
}

export async function startTestApp(): Promise<TestApp> {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  const exists = await admin.query(
    "SELECT 1 FROM pg_database WHERE datname = 'kerbwise_test'",
  );
  if (exists.rowCount === 0) await admin.query('CREATE DATABASE kerbwise_test');
  await admin.end();

  const client = new pg.Client({ connectionString: TEST_URL });
  await client.connect();
  await migrate(client);
  await client.end();

  const pool = createPool(TEST_URL);
  const config: Config = {
    databaseUrl: TEST_URL,
    webhookSecret: SECRET,
    adminToken: ADMIN_TOKEN,
    port: 0,
    logLevel: 'silent',
  };
  const app = buildApp(config, pool);
  await app.ready();
  return {
    app,
    pool,
    close: async () => {
      await app.close();
      await pool.end();
    },
  };
}

export async function resetTables(pool: pg.Pool): Promise<void> {
  await pool.query(
    'TRUNCATE review_items, webhook_events, idempotency_keys, orders CASCADE',
  );
}

let counter = 0;
export const eventId = (): string => `evt_test_${Date.now()}_${++counter}`;

export function signed(
  raw: string,
  t = Math.floor(Date.now() / 1000),
  secret = SECRET,
): Record<string, string> {
  const v1 = createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  return { 'brindlepay-signature': `t=${t},v1=${v1}` };
}

export function eventBody(
  type: string,
  orderRef: string,
  amount: number,
  over: { id?: string; created?: number } = {},
): string {
  return JSON.stringify({
    id: over.id ?? eventId(),
    type,
    created: over.created ?? Math.floor(Date.now() / 1000),
    data: { orderRef, amount, currency: 'GBP' },
  });
}

export async function makeOrder(
  app: FastifyInstance,
  amount: number,
): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/orders',
    payload: {
      customerName: 'Test Customer',
      email: 'test.customer@mail.example',
      amount,
      currency: 'GBP',
    },
  });
  return res.json<{ id: string }>().id;
}

export async function statusOf(
  app: FastifyInstance,
  id: string,
): Promise<string> {
  const res = await app.inject({ method: 'GET', url: `/orders/${id}` });
  return res.json<{ status: string }>().status;
}
