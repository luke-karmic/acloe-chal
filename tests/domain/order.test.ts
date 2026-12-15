import { describe, expect, it } from 'vitest';

import { poundsToPence } from '@/domain/money';
import { maskEmail, parseNewOrder } from '@/domain/order';

const good = {
  customerName: 'Amara Obi',
  email: 'Amara@Mail.example',
  amount: 24.5,
  currency: 'GBP',
};

describe('poundsToPence', () => {
  it.each([
    [24.5, 2450],
    [19.99, 1999],
    [58, 5800],
    [0.01, 1],
    [1.1, 110],
    [4.35, 435],
  ])('£%s is %s pence, exactly', (pounds, pence) => {
    expect(poundsToPence(pounds)).toBe(pence);
  });

  it.each([0, -5, 19.999, 0.001, NaN, Infinity, 50_000.01])(
    'refuses %s',
    (pounds) => {
      expect(poundsToPence(pounds)).toBeNull();
    },
  );
});

describe('parseNewOrder', () => {
  it('accepts a good order and lower-cases the email', () => {
    expect(parseNewOrder(good)).toEqual({
      ok: true,
      order: {
        customerName: 'Amara Obi',
        email: 'amara@mail.example',
        amountPence: 2450,
        currency: 'GBP',
      },
    });
  });

  it.each([
    ['no email', { ...good, email: undefined }],
    ['a bad email', { ...good, email: 'not-an-email' }],
    ['no name', { ...good, customerName: '  ' }],
    ['a negative amount', { ...good, amount: -5 }],
    ['an amount as text', { ...good, amount: '24.50' }],
    ['three decimals', { ...good, amount: 1.234 }],
    ['euros (not yet)', { ...good, currency: 'EUR' }],
    ['no body', undefined],
  ])('refuses %s', (_name, body) => {
    expect(parseNewOrder(body).ok).toBe(false);
  });
});

describe('maskEmail', () => {
  it('keeps the first letter and the domain', () => {
    expect(maskEmail('test.customer@mail.example')).toBe('t***@mail.example');
    expect(maskEmail('nonsense')).toBe('***');
  });
});
