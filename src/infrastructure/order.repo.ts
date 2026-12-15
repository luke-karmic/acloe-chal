import type { Order, OrderStatus } from '@/domain/order';
import type { Queryable } from '@/infrastructure/db';

interface OrderRow {
  id: string;
  customer_name: string;
  email: string;
  amount_pence: number;
  currency: string;
  status: OrderStatus;
  created_at: Date;
  paid_at: Date | null;
}

const COLUMNS =
  'id, customer_name, email, amount_pence, currency, status, created_at, paid_at';

function toOrder(row: OrderRow): Order {
  return {
    id: row.id,
    customerName: row.customer_name,
    email: row.email,
    amountPence: row.amount_pence,
    currency: row.currency,
    status: row.status,
    createdAt: row.created_at,
    paidAt: row.paid_at,
  };
}

export async function findOrder(
  db: Queryable,
  id: string,
  options: { lock?: boolean } = {},
): Promise<Order | null> {
  const { rows } = await db.query<OrderRow>(
    `SELECT ${COLUMNS} FROM orders WHERE id = $1${options.lock ? ' FOR UPDATE' : ''}`,
    [id],
  );
  return rows[0] ? toOrder(rows[0]) : null;
}

export async function insertOrder(
  db: Queryable,
  order: {
    id: string;
    customerName: string;
    email: string;
    amountPence: number;
    currency: string;
  },
): Promise<Order> {
  const { rows } = await db.query<OrderRow>(
    `INSERT INTO orders (id, customer_name, email, amount_pence, currency)
     VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
    [
      order.id,
      order.customerName,
      order.email,
      order.amountPence,
      order.currency,
    ],
  );
  return toOrder(requireRow(rows));
}

export async function markPaid(
  db: Queryable,
  id: string,
  eventId: string,
): Promise<void> {
  await db.query(
    `UPDATE orders SET status = 'paid', paid_event_id = $2, paid_at = now()
     WHERE id = $1 AND status = 'pending'`,
    [id, eventId],
  );
}

function requireRow(rows: Array<OrderRow>): OrderRow {
  const row = rows[0];
  if (!row) throw new Error('INSERT ... RETURNING gave no row');
  return row;
}
