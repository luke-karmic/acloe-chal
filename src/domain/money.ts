// Money is whole pence from the moment it enters the system. A float such as
// 19.99 * 100 is 1998.9999999999998; comparing that with 1999 is how a paid
// order ends up "not matching".

/** The largest single order we accept: £50,000. A typo guard, not a business rule. */
export const MAX_ORDER_PENCE = 5_000_000;

/**
 * Pounds as sent by a client (a JSON number) to whole pence, or null when it is
 * not a positive amount with at most two decimals.
 */
export function poundsToPence(pounds: number): number | null {
  if (!Number.isFinite(pounds) || pounds <= 0) return null;
  const pence = Math.round(pounds * 100);
  // 24.5 and 19.99 land within float noise of a whole number of pence;
  // 19.999 does not, and is refused rather than rounded.
  if (Math.abs(pounds * 100 - pence) > 1e-6) return null;
  if (pence < 1 || pence > MAX_ORDER_PENCE) return null;
  return pence;
}

export function penceToPounds(pence: number): number {
  return pence / 100;
}

/** "£58.00", for people reading the review page. */
export function formatPence(pence: number, currency: string): string {
  const symbol = currency === 'GBP' ? '£' : currency === 'EUR' ? '€' : '';
  const text = (pence / 100).toFixed(2);
  return symbol ? `${symbol}${text}` : `${text} ${currency}`;
}
