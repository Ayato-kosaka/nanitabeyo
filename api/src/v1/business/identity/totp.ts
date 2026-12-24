import { createHmac, randomBytes } from 'node:crypto';
import { isSameText } from '../../../core/business/secrets';

/**
 * #2194 認証アプリの 6 桁（RFC 6238。30 秒ごと・SHA-1）。
 * 認証アプリが事実上この組み合わせしか受け付けないので、選べるようにしない。
 */
const STEP_SECONDS = 30;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const newTotpSecret = () => randomBytes(20);

export function toBase32(bytes: Buffer): string {
  const bits = [...bytes]
    .map((byte) => byte.toString(2).padStart(8, '0'))
    .join('');
  return (bits.match(/.{1,5}/g) ?? [])
    .map((chunk) => BASE32[parseInt(chunk.padEnd(5, '0'), 2)])
    .join('');
}

export function totpUri(secret: Buffer, account: string): string {
  const issuer = 'なに食べよ 店舗';
  const params = new URLSearchParams({ secret: toBase32(secret), issuer });
  // 一部の認証アプリは «+» を空白と読まない
  return `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?${params.toString().replaceAll('+', '%20')}`;
}

export function totpCode(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const offset = mac[19] & 0x0f;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(
    6,
    '0',
  );
}

export const totpStep = (now: number) => Math.floor(now / 1000 / STEP_SECONDS);

/**
 * 端末の時計のずれを見て、前後 1 つまで許す。
 * @returns 合った回。`lastUsedStep` より新しい回だけを通す（のぞき見た同じ 6 桁を使わせない）
 */
export function findTotpStep(
  secret: Buffer,
  code: string,
  now: number,
  lastUsedStep: number | null,
): number | null {
  const current = totpStep(now);
  return (
    [current, current - 1, current + 1].find(
      (step) =>
        (lastUsedStep === null || step > lastUsedStep) &&
        isSameText(totpCode(secret, step), code),
    ) ?? null
  );
}
