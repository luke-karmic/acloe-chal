import { createHmac, timingSafeEqual } from 'node:crypto';

// Brindlepay-Signature: t=<unix seconds>,v1=<hex>[,v1=<hex>]
// v1 = HMAC-SHA256(secret, `${t}.${raw body}`), hex. Two v1 values appear
// while a secret is being rotated; either one may match.

export interface ParsedSignature {
  t: number;
  signatures: Array<string>;
}

/**
 * How far the signed time may be from our clock. Brindlepay re-sends the
 * ORIGINAL header on every retry for up to 24 hours, so a genuine retry is
 * always as old as the outage. A 5 minute window rejects every retry after the
 * fourth minute, which is what stranded order 1057 on Monday. Old but correctly
 * signed is accepted up to 25 hours; replays are stopped by the event id.
 */
export const MAX_AGE_SECONDS = 25 * 60 * 60;
/** A timestamp from the future is a clock fault or a forgery. */
export const MAX_FUTURE_SECONDS = 5 * 60;

export type SignatureResult = 'ok' | 'malformed' | 'mismatch' | 'out_of_window';

const HEX_64 = /^[0-9a-f]{64}$/;

export function parseSignatureHeader(
  header: string | undefined,
): ParsedSignature | null {
  if (!header || header.length > 1000) return null;
  let t: number | null = null;
  const signatures: Array<string> = [];
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === 't' && /^\d{1,12}$/.test(value)) t = Number(value);
    else if (key === 'v1' && HEX_64.test(value.toLowerCase()))
      signatures.push(value.toLowerCase());
  }
  if (t === null || signatures.length === 0) return null;
  return { t, signatures };
}

export function sign(secret: string, t: number, rawBody: Buffer): string {
  return createHmac('sha256', secret)
    .update(`${t}.`)
    .update(rawBody)
    .digest('hex');
}

export function verifySignature(
  secret: string,
  header: string | undefined,
  rawBody: Buffer,
  nowSeconds: number,
): SignatureResult {
  const parsed = parseSignatureHeader(header);
  if (!parsed) return 'malformed';

  const expected = Buffer.from(sign(secret, parsed.t, rawBody), 'hex');
  // No early exit: every candidate is compared, in constant time.
  let matched = false;
  for (const candidate of parsed.signatures) {
    const got = Buffer.from(candidate, 'hex');
    if (got.length === expected.length && timingSafeEqual(got, expected))
      matched = true;
  }
  if (!matched) return 'mismatch';

  const age = nowSeconds - parsed.t;
  if (age > MAX_AGE_SECONDS || age < -MAX_FUTURE_SECONDS)
    return 'out_of_window';
  return 'ok';
}
