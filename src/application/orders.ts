import { createHash, randomUUID } from 'node:crypto';

import type pg from 'pg';

import { penceToPounds } from '@/domain/money';
import { isOrderId, maskEmail, parseNewOrder } from '@/domain/order';
import type { NewOrder, Order } from '@/domain/order';
import { withTransaction } from '@/infrastructure/db';
import { claimKey } from '@/infrastructure/idempotency.repo';
import { findOrder, insertOrder } from '@/infrastructure/order.repo';

/** What leaves the API. The email is masked: ids are not secrets, so nor is the order. */
export interface OrderView {
  id: string;
  customerName: string;
  email: string;
  amount: number;
  currency: string;
  status: string;
  createdAt: string;
  paidAt: string | null;
}

export function toView(order: Order): OrderView {
  return {
    id: order.id,
    customerName: order.customerName,
    email: maskEmail(order.email),
    amount: penceToPounds(order.amountPence),
    currency: order.currency,
    status: order.status,
    createdAt: order.createdAt.toISOString(),
    paidAt: order.paidAt ? order.paidAt.toISOString() : null,
  };
}

export type CreateResult =
  | { kind: 'created'; order: OrderView }
  | { kind: 'invalid'; problems: Array<string> }
  | { kind: 'key_reused' };

function hashRequest(order: NewOrder): string {
  return createHash('sha256').update(JSON.stringify(order)).digest('hex');
}

/**
 * Makes a pending order. With an Idempotency-Key, the same key always answers
 * with the same order, even when two requests arrive at the same moment.
 */
export async function createOrder(
  pool: pg.Pool,
  body: unknown,
  idempotencyKey: string | undefined,
): Promise<CreateResult> {
  const parsed = parseNewOrder(body);
  if (!parsed.ok) return { kind: 'invalid', problems: parsed.problems };
  const input = parsed.order;
  const id = randomUUID();

  return withTransaction(pool, async (tx): Promise<CreateResult> => {
    if (idempotencyKey !== undefined) {
      const claim = await claimKey(tx, idempotencyKey, hashRequest(input), id);
      if (!claim.claimed) {
        // Same key, different order: a client bug, not a double tap.
        if (claim.requestHash !== hashRequest(input))
          return { kind: 'key_reused' };
        const existing = await findOrder(tx, claim.orderId);
        if (!existing) throw new Error('idempotent order missing');
        return { kind: 'created', order: toView(existing) };
      }
    }
    return {
      kind: 'created',
      order: toView(await insertOrder(tx, { id, ...input })),
    };
  });
}

export async function getOrder(
  pool: pg.Pool,
  id: string,
): Promise<OrderView | null> {
  if (!isOrderId(id)) return null;
  const order = await findOrder(pool, id);
  return order ? toView(order) : null;
}
