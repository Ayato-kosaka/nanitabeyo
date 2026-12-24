import { findTotpStep, toBase32, totpCode, totpStep, totpUri } from './totp';

// RFC 6238 Appendix B の SHA-1 の例（8 桁の下 6 桁）
const SECRET = Buffer.from('12345678901234567890');

describe('認証アプリの 6 桁', () => {
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ])('RFC 6238 の例 %d 秒 → %s', (seconds, expected) => {
    expect(totpCode(SECRET, totpStep(seconds * 1000))).toBe(expected);
  });

  it('前後 1 つまで通し、使った回と 2 つ前は断る', () => {
    const now = 1_700_000_000_000;
    const step = totpStep(now);
    const at = (offset: number) => totpCode(SECRET, step + offset);
    expect(findTotpStep(SECRET, at(0), now, null)).toBe(step);
    expect(findTotpStep(SECRET, at(-1), now, null)).toBe(step - 1);
    expect(findTotpStep(SECRET, at(1), now, null)).toBe(step + 1);
    expect(findTotpStep(SECRET, at(-2), now, null)).toBeNull();
    expect(findTotpStep(SECRET, at(0), now, step)).toBeNull();
  });

  it('QR の中身に、秘密と発行者が入る', () => {
    expect(toBase32(SECRET)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(totpUri(SECRET, 'a@example.com')).toContain(
      'secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
    );
    expect(totpUri(SECRET, 'a@example.com')).not.toContain('+');
  });
});
