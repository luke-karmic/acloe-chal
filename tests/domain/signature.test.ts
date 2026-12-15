import { describe, expect, it } from 'vitest';

import {
  MAX_AGE_SECONDS,
  parseSignatureHeader,
  sign,
  verifySignature,
} from '@/domain/signature';

const SECRET = 'whsec_challenge_secret';
const NOW = 1_790_000_000;
const body = Buffer.from('{"id":"evt_1","type":"payment.succeeded"}');
const header = (t: number, ...sigs: Array<string>): string =>
  `t=${t},${sigs.map((s) => `v1=${s}`).join(',')}`;

describe('verifySignature', () => {
  it('accepts a correctly signed body', () => {
    const h = header(NOW, sign(SECRET, NOW, body));
    expect(verifySignature(SECRET, h, body, NOW)).toBe('ok');
  });

  it('refuses a signature made with another secret', () => {
    const h = header(NOW, sign('whsec_wrong_secret', NOW, body));
    expect(verifySignature(SECRET, h, body, NOW)).toBe('mismatch');
  });

  it('refuses a body that was changed after signing', () => {
    const h = header(NOW, sign(SECRET, NOW, body));
    expect(verifySignature(SECRET, h, Buffer.from('{"id":"x"}'), NOW)).toBe(
      'mismatch',
    );
  });

  it('checks the exact bytes: the same JSON with other spacing does not verify', () => {
    const spaced = Buffer.from(
      '{ "id": "evt_1", "type": "payment.succeeded" }',
    );
    const h = header(NOW, sign(SECRET, NOW, spaced));
    expect(verifySignature(SECRET, h, spaced, NOW)).toBe('ok');
    expect(verifySignature(SECRET, h, body, NOW)).toBe('mismatch');
  });

  it('accepts either of two v1 values during a secret rotation', () => {
    const old = sign('whsec_old_secret', NOW, body);
    const current = sign(SECRET, NOW, body);
    expect(verifySignature(SECRET, header(NOW, old, current), body, NOW)).toBe(
      'ok',
    );
    expect(verifySignature(SECRET, header(NOW, current, old), body, NOW)).toBe(
      'ok',
    );
  });

  it('accepts a genuine retry hours later: it carries its original header', () => {
    const t = NOW - 2 * 60 * 60;
    expect(
      verifySignature(SECRET, header(t, sign(SECRET, t, body)), body, NOW),
    ).toBe('ok');
  });

  it('refuses a correctly signed request older than the 24 hour retry window', () => {
    const t = NOW - MAX_AGE_SECONDS - 1;
    expect(
      verifySignature(SECRET, header(t, sign(SECRET, t, body)), body, NOW),
    ).toBe('out_of_window');
  });

  it('refuses a timestamp from the future', () => {
    const t = NOW + 3600;
    expect(
      verifySignature(SECRET, header(t, sign(SECRET, t, body)), body, NOW),
    ).toBe('out_of_window');
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['garbled', 'v1=,t='],
    ['no timestamp', `v1=${'a'.repeat(64)}`],
    ['no signature', 't=1790000000'],
    ['short hex', 't=1790000000,v1=abcd'],
    ['not hex', `t=1790000000,v1=${'z'.repeat(64)}`],
  ])('treats a %s header as malformed, without throwing', (_name, h) => {
    expect(verifySignature(SECRET, h, body, NOW)).toBe('malformed');
  });
});

describe('parseSignatureHeader', () => {
  it('reads both values and tolerates spaces and upper case hex', () => {
    const a = 'A'.repeat(64);
    const b = 'b'.repeat(64);
    expect(parseSignatureHeader(`t=5, v1=${a}, v1=${b}`)).toEqual({
      t: 5,
      signatures: ['a'.repeat(64), b],
    });
  });
});
