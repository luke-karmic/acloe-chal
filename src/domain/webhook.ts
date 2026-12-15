import { z } from 'zod';

import { formatPence } from '@/domain/money';
import { isOrderId } from '@/domain/order';
import type { Order } from '@/domain/order';

// What Brindlepay sends. `data` is only checked for the types we act on, so a
// type added later (payment.disputed) is stored and acknowledged, not refused.
const envelopeSchema = z.object({
  id: z.string().min(1).max(200),
  type: z.string().min(1).max(100),
  created: z.number().int(),
  data: z.record(z.string(), z.unknown()),
});

const paymentDataSchema = z.object({
  orderRef: z.string().min(1).max(100),
  amount: z.number().int().positive(),
  currency: z.string().min(1).max(10),
});

export interface PaymentEvent {
  id: string;
  type: string;
  created: number;
  orderRef: string | null;
  amount: number | null;
  currency: string | null;
}

export type ParsedEvent =
  { ok: true; event: PaymentEvent } | { ok: false; problem: string };

export function parseEvent(rawBody: Buffer): ParsedEvent {
  let json: unknown;
  try {
    json = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return { ok: false, problem: 'body is not JSON' };
  }
  const envelope = envelopeSchema.safeParse(json);
  if (!envelope.success) {
    return { ok: false, problem: 'not a Brindlepay event' };
  }
  const { id, type, created, data } = envelope.data;
  const acted = type === 'payment.succeeded' || type === 'payment.failed';
  const payment = paymentDataSchema.safeParse(data);
  if (acted && !payment.success) {
    return { ok: false, problem: `${type} without orderRef, amount, currency` };
  }
  return {
    ok: true,
    event: {
      id,
      type,
      created,
      orderRef: payment.success
        ? payment.data.orderRef
        : typeof data.orderRef === 'string'
          ? data.orderRef
          : null,
      amount: payment.success ? payment.data.amount : null,
      currency: payment.success ? payment.data.currency : null,
    },
  };
}

export type Outcome =
  | 'paid'
  | 'already_paid'
  | 'second_payment'
  | 'amount_mismatch'
  | 'unknown_order'
  | 'failed_recorded'
  | 'refund_for_review'
  | 'ignored_type';

export type ReviewReason =
  'amount_mismatch' | 'unknown_order' | 'second_payment' | 'refund';

export interface Decision {
  outcome: Outcome;
  markPaid: boolean;
  review: { reason: ReviewReason; detail: string } | null;
}

/**
 * What to do with one verified, not-seen-before event. Pure: the caller loads
 * the order (locked) and applies the answer.
 *
 * The rule that matters: an order becomes paid only when the money matches to
 * the penny and currency, and nothing ever moves a paid order backwards.
 * Everything odd goes to a person (the review list) and gets a 2xx, because
 * Brindlepay retrying the same event for a day would not change the answer.
 */
export function decide(event: PaymentEvent, order: Order | null): Decision {
  switch (event.type) {
    case 'payment.succeeded': {
      if (!order || !event.orderRef || !isOrderId(event.orderRef)) {
        return {
          outcome: 'unknown_order',
          markPaid: false,
          review: {
            reason: 'unknown_order',
            detail: `Payment ${money(event)} for order "${event.orderRef ?? ''}", which does not exist.`,
          },
        };
      }
      if (order.status === 'paid') {
        // Same money again under a new event id: the customer may have been
        // charged twice. Never silently swallow that.
        return {
          outcome: 'second_payment',
          markPaid: false,
          review: {
            reason: 'second_payment',
            detail: `A second payment of ${money(event)} arrived for an order that is already paid. The customer may have been charged twice.`,
          },
        };
      }
      if (
        event.amount !== order.amountPence ||
        event.currency !== order.currency
      ) {
        return {
          outcome: 'amount_mismatch',
          markPaid: false,
          review: {
            reason: 'amount_mismatch',
            detail: `Order is for ${formatPence(order.amountPence, order.currency)} but ${money(event)} was paid. The order was left pending.`,
          },
        };
      }
      return { outcome: 'paid', markPaid: true, review: null };
    }
    case 'payment.failed':
      // A failure never changes an order. If it arrives after a success it is
      // stale; if the order is pending it simply stays pending (the customer
      // can pay again).
      return { outcome: 'failed_recorded', markPaid: false, review: null };
    case 'refund.created':
      return {
        outcome: 'refund_for_review',
        markPaid: false,
        review: {
          reason: 'refund',
          detail: `Brindlepay reports a refund${event.orderRef ? ` for order ${event.orderRef}` : ''}. Refunds are handled by hand.`,
        },
      };
    default:
      return { outcome: 'ignored_type', markPaid: false, review: null };
  }
}

function money(event: PaymentEvent): string {
  return event.amount === null || event.currency === null
    ? 'an unknown amount'
    : formatPence(event.amount, event.currency);
}
