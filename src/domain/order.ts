import { z } from 'zod';

import { poundsToPence } from '@/domain/money';

// Only pounds today. Dublin means adding 'EUR' here and nowhere else: the
// currency is stored with every order and compared on every payment.
export const SUPPORTED_CURRENCIES = ['GBP'] as const;
export type Currency = (typeof SUPPORTED_CURRENCIES)[number];

export type OrderStatus = 'pending' | 'paid';

export interface Order {
  id: string;
  customerName: string;
  email: string;
  amountPence: number;
  currency: string;
  status: OrderStatus;
  createdAt: Date;
  paidAt: Date | null;
}

export interface NewOrder {
  customerName: string;
  email: string;
  amountPence: number;
  currency: Currency;
}

const createOrderSchema = z.object({
  customerName: z.string().trim().min(1).max(200),
  email: z.email().max(254),
  amount: z.number(),
  currency: z.enum(SUPPORTED_CURRENCIES),
});

export type ParsedOrder =
  { ok: true; order: NewOrder } | { ok: false; problems: Array<string> };

export function parseNewOrder(body: unknown): ParsedOrder {
  const parsed = createOrderSchema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map(
        (i) => `${i.path.join('.') || 'body'}: ${i.message}`,
      ),
    };
  }
  const pence = poundsToPence(parsed.data.amount);
  if (pence === null) {
    return {
      ok: false,
      problems: [
        'amount: must be above 0, up to £50,000, with at most 2 decimals',
      ],
    };
  }
  return {
    ok: true,
    order: {
      customerName: parsed.data.customerName,
      email: parsed.data.email.toLowerCase(),
      amountPence: pence,
      currency: parsed.data.currency,
    },
  };
}

/** "e***@mail.example". The same shape the platform log uses. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '***';
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isOrderId(value: string): boolean {
  return UUID.test(value);
}
