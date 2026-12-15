import type { Queryable } from '@/infrastructure/db';

export type ClaimResult =
  { claimed: true } | { claimed: false; orderId: string; requestHash: string };

/**
 * Reserve a checkout key for an order id. Two taps at once: the second INSERT
 * waits for the first transaction, then sees the conflict and gets the first
 * tap's order id instead.
 */
export async function claimKey(
  db: Queryable,
  key: string,
  requestHash: string,
  orderId: string,
): Promise<ClaimResult> {
  const inserted = await db.query(
    `INSERT INTO idempotency_keys (key, request_hash, order_id)
     VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING`,
    [key, requestHash, orderId],
  );
  if (inserted.rowCount === 1) return { claimed: true };
  const { rows } = await db.query<{ order_id: string; request_hash: string }>(
    'SELECT order_id, request_hash FROM idempotency_keys WHERE key = $1',
    [key],
  );
  const row = rows[0];
  if (!row) throw new Error('idempotency key vanished');
  return {
    claimed: false,
    orderId: row.order_id,
    requestHash: row.request_hash,
  };
}
