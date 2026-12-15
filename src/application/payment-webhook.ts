import type pg from 'pg';

import { isOrderId } from '@/domain/order';
import { verifySignature } from '@/domain/signature';
import { decide, parseEvent } from '@/domain/webhook';
import type { Outcome } from '@/domain/webhook';
import { withTransaction } from '@/infrastructure/db';
import { findOrder, markPaid } from '@/infrastructure/order.repo';
import {
  addReviewItem,
  recordEvent,
  setOutcome,
} from '@/infrastructure/webhook.repo';

export type WebhookResult =
  | { status: 200; outcome: Outcome | 'duplicate' }
  | { status: 400; problem: string }
  | { status: 401; problem: string };

export interface WebhookInput {
  secret: string;
  signatureHeader: string | undefined;
  rawBody: Buffer;
  nowSeconds: number;
}

/**
 * One delivery from Brindlepay. Order of operations matters:
 *  1. Check the signature over the raw bytes, before anything is parsed.
 *  2. Record the event id and apply its effect in ONE transaction, so a crash
 *     between "seen" and "done" cannot leave a paid order marked as seen only.
 *  3. Answer 2xx for everything we understood, including oddities that go to a
 *     person: retrying them for a day would change nothing.
 */
export async function handleWebhook(
  pool: pg.Pool,
  input: WebhookInput,
): Promise<WebhookResult> {
  const sig = verifySignature(
    input.secret,
    input.signatureHeader,
    input.rawBody,
    input.nowSeconds,
  );
  if (sig !== 'ok') return { status: 401, problem: `signature ${sig}` };

  const parsed = parseEvent(input.rawBody);
  if (!parsed.ok) return { status: 400, problem: parsed.problem };
  const event = parsed.event;

  return withTransaction(pool, async (tx): Promise<WebhookResult> => {
    const first = await recordEvent(tx, {
      id: event.id,
      type: event.type,
      orderRef: event.orderRef,
      created: event.created,
      rawPayload: input.rawBody.toString('utf8'),
    });
    if (!first) return { status: 200, outcome: 'duplicate' };

    // Lock the order so two different events for it are applied one at a time.
    const order =
      event.orderRef && isOrderId(event.orderRef)
        ? await findOrder(tx, event.orderRef, { lock: true })
        : null;
    const decision = decide(event, order);

    if (decision.markPaid && order) await markPaid(tx, order.id, event.id);
    if (decision.review) {
      await addReviewItem(tx, {
        eventId: event.id,
        orderId: order?.id ?? null,
        reason: decision.review.reason,
        detail: decision.review.detail,
      });
    }
    await setOutcome(tx, event.id, decision.outcome);
    return { status: 200, outcome: decision.outcome };
  });
}
