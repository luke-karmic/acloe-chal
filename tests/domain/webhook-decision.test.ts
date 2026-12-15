import { describe, expect, it } from 'vitest';

import type { Order } from '@/domain/order';
import { decide, parseEvent } from '@/domain/webhook';
import type { PaymentEvent } from '@/domain/webhook';

const ID = '3f2b1c9e-6a1d-4c57-9d58-0a1b2c3d4e5f';
const order = (over: Partial<Order> = {}): Order => ({
  id: ID,
  customerName: 'Amara Obi',
  email: 'amara@mail.example',
  amountPence: 5800,
  currency: 'GBP',
  status: 'pending',
  createdAt: new Date(0),
  paidAt: null,
  ...over,
});
const event = (over: Partial<PaymentEvent> = {}): PaymentEvent => ({
  id: 'evt_1',
  type: 'payment.succeeded',
  created: 1,
  orderRef: ID,
  amount: 5800,
  currency: 'GBP',
  ...over,
});

describe('decide', () => {
  it('marks paid only when amount and currency match to the penny', () => {
    expect(decide(event(), order())).toMatchObject({
      outcome: 'paid',
      markPaid: true,
      review: null,
    });
  });

  it.each([
    ['too much', { amount: 6000 }],
    ['too little', { amount: 5799 }],
    ['the wrong currency', { currency: 'EUR' }],
  ])('leaves the order pending and flags it when %s was paid', (_n, over) => {
    const d = decide(event(over), order());
    expect(d.markPaid).toBe(false);
    expect(d.review?.reason).toBe('amount_mismatch');
  });

  it('flags a payment for an order that does not exist', () => {
    expect(decide(event(), null).review?.reason).toBe('unknown_order');
    expect(decide(event({ orderRef: '1' }), order()).review?.reason).toBe(
      'unknown_order',
    );
  });

  it('flags a second payment for an order already paid, as a possible double charge', () => {
    const d = decide(event({ id: 'evt_2' }), order({ status: 'paid' }));
    expect(d.markPaid).toBe(false);
    expect(d.review?.reason).toBe('second_payment');
  });

  it('never moves a paid order backwards on a failed event', () => {
    const d = decide(
      event({ type: 'payment.failed' }),
      order({ status: 'paid' }),
    );
    expect(d).toEqual({
      outcome: 'failed_recorded',
      markPaid: false,
      review: null,
    });
  });

  it('sends refunds to a person and ignores types it does not know', () => {
    expect(
      decide(event({ type: 'refund.created' }), order()).review?.reason,
    ).toBe('refund');
    expect(decide(event({ type: 'payment.disputed' }), order())).toEqual({
      outcome: 'ignored_type',
      markPaid: false,
      review: null,
    });
  });
});

describe('parseEvent', () => {
  const raw = (o: unknown): Buffer => Buffer.from(JSON.stringify(o));

  it('reads a payment event', () => {
    const parsed = parseEvent(
      raw({
        id: 'evt_1',
        type: 'payment.succeeded',
        created: 5,
        data: { orderRef: ID, amount: 5800, currency: 'GBP' },
      }),
    );
    expect(parsed).toEqual({ ok: true, event: event({ created: 5 }) });
  });

  it('accepts a type it does not know, with data of any shape', () => {
    const parsed = parseEvent(
      raw({ id: 'e', type: 'payment.disputed', created: 5, data: { x: 1 } }),
    );
    expect(parsed.ok).toBe(true);
  });

  it.each([
    ['broken JSON', Buffer.from('{"id": "evt_broken')],
    ['a JSON array', raw([1, 2])],
    [
      'a payment without an amount',
      raw({
        id: 'e',
        type: 'payment.succeeded',
        created: 1,
        data: { orderRef: ID, currency: 'GBP' },
      }),
    ],
    [
      'a fractional amount',
      raw({
        id: 'e',
        type: 'payment.succeeded',
        created: 1,
        data: { orderRef: ID, amount: 19.99, currency: 'GBP' },
      }),
    ],
  ])('refuses %s', (_n, body) => {
    expect(parseEvent(body).ok).toBe(false);
  });
});
