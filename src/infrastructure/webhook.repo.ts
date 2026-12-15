import type { ReviewReason } from '@/domain/webhook';
import type { Queryable } from '@/infrastructure/db';

/** False when this event id was already stored: a duplicate delivery. */
export async function recordEvent(
  db: Queryable,
  event: {
    id: string;
    type: string;
    orderRef: string | null;
    created: number;
    rawPayload: string;
  },
): Promise<boolean> {
  const result = await db.query(
    `INSERT INTO webhook_events (event_id, type, order_ref, created, outcome, raw_payload)
     VALUES ($1, $2, $3, $4, 'received', $5::jsonb) ON CONFLICT (event_id) DO NOTHING`,
    [event.id, event.type, event.orderRef, event.created, event.rawPayload],
  );
  return result.rowCount === 1;
}

export async function setOutcome(
  db: Queryable,
  eventId: string,
  outcome: string,
): Promise<void> {
  await db.query('UPDATE webhook_events SET outcome = $2 WHERE event_id = $1', [
    eventId,
    outcome,
  ]);
}

export async function addReviewItem(
  db: Queryable,
  item: {
    eventId: string;
    orderId: string | null;
    reason: ReviewReason;
    detail: string;
  },
): Promise<void> {
  await db.query(
    'INSERT INTO review_items (event_id, order_id, reason, detail) VALUES ($1, $2, $3, $4)',
    [item.eventId, item.orderId, item.reason, item.detail],
  );
}

export interface ReviewRow {
  id: string;
  createdAt: Date;
  reason: string;
  detail: string;
  orderId: string | null;
  customerName: string | null;
  eventId: string;
}

/** Open items, newest first. Customer name yes, email never. */
export async function listOpenReviewItems(
  db: Queryable,
  limit: number,
): Promise<Array<ReviewRow>> {
  const { rows } = await db.query<{
    id: string;
    created_at: Date;
    reason: string;
    detail: string;
    order_id: string | null;
    customer_name: string | null;
    event_id: string;
  }>(
    `SELECT r.id, r.created_at, r.reason, r.detail, r.order_id, o.customer_name, r.event_id
     FROM review_items r LEFT JOIN orders o ON o.id = r.order_id
     WHERE r.resolved_at IS NULL ORDER BY r.created_at DESC LIMIT $1`,
    [limit],
  );
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.created_at,
    reason: r.reason,
    detail: r.detail,
    orderId: r.order_id,
    customerName: r.customer_name,
    eventId: r.event_id,
  }));
}

/** True when an open item was found and closed. */
export async function resolveReviewItem(
  db: Queryable,
  id: string,
): Promise<boolean> {
  const result = await db.query(
    'UPDATE review_items SET resolved_at = now() WHERE id = $1 AND resolved_at IS NULL',
    [id],
  );
  return result.rowCount === 1;
}
