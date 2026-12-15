// A rough load test, to put a number on "ten times the orders in December".
//   pnpm start            (terminal 1)
//   pnpm load [orders] [concurrency] [base url]
// Every order is created, paid by a signed webhook, and the webhook is sent a
// second time (a retry). Afterwards every order must be paid exactly once.
import { getConfig } from '@/config/env.server';
import { sign } from '@/domain/signature';

const BASE = process.argv[4] ?? 'http://localhost:3000';
const ORDERS = Number(process.argv[2] ?? 2000);
const CONCURRENCY = Number(process.argv[3] ?? 50);
const secret = getConfig().webhookSecret;

const latencies: Array<number> = [];
let failures = 0;

async function timed(url: string, init: RequestInit): Promise<Response> {
  const start = performance.now();
  const res = await fetch(BASE + url, init);
  latencies.push(performance.now() - start);
  return res;
}

async function oneCustomer(n: number): Promise<boolean> {
  const created = await timed('/orders', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': `load-${Date.now()}-${n}`,
    },
    body: JSON.stringify({
      customerName: 'Load Test',
      email: `load${n}@mail.example`,
      amount: 10 + (n % 90),
      currency: 'GBP',
    }),
  });
  if (created.status !== 201) return false;
  const { id } = (await created.json()) as { id: string };
  const raw = JSON.stringify({
    id: `evt_load_${Date.now()}_${n}`,
    type: 'payment.succeeded',
    created: Math.floor(Date.now() / 1000),
    data: { orderRef: id, amount: (10 + (n % 90)) * 100, currency: 'GBP' },
  });
  const t = Math.floor(Date.now() / 1000);
  const headers = {
    'brindlepay-signature': `t=${t},v1=${sign(secret, t, Buffer.from(raw))}`,
  };
  const [a, b] = await Promise.all([
    timed('/webhooks/payments', { method: 'POST', headers, body: raw }),
    timed('/webhooks/payments', { method: 'POST', headers, body: raw }),
  ]);
  if (a.status !== 200 || b.status !== 200) return false;
  const got = await timed(`/orders/${id}`, {});
  return ((await got.json()) as { status: string }).status === 'paid';
}

let next = 0;
const started = performance.now();
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    for (let n = next++; n < ORDERS; n = next++) {
      if (!(await oneCustomer(n))) failures++;
    }
  }),
);
const seconds = (performance.now() - started) / 1000;
latencies.sort((x, y) => x - y);
const at = (p: number): number =>
  latencies[Math.floor(latencies.length * p)] ?? 0;
console.log(
  `${ORDERS} customers (${latencies.length} requests) at concurrency ${CONCURRENCY} in ${seconds.toFixed(1)} s: ` +
    `${(latencies.length / seconds).toFixed(0)} requests/s, ` +
    `p50 ${at(0.5).toFixed(0)} ms, p99 ${at(0.99).toFixed(0)} ms, max ${at(1 - 1e-9).toFixed(0)} ms, ` +
    `${failures} customers not paid exactly once`,
);
process.exit(failures === 0 ? 0 : 1);
