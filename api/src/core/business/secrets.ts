import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';
import { type GuestLinkKind, LINK_CODE_LENGTH } from '@shared/domain/guestLink';
import { env } from '../config/env';
import { unavailable } from './business-error';

/**
 * #2194 店向けの鍵と PIN。
 *
 * 【設計】
 * - 端末・操作者・API の鍵は 256 bit の乱数なので、DB には SHA-256 だけを置く。
 * - PIN は 4 桁 = 1 万通り、登録コードと復旧コードも人が打てる長さしかなく、どんなハッシュでも DB が漏れれば解ける。
 *   DB の外にある秘密（BUSINESS_TOKEN_SECRET）を混ぜる。
 */
export const DEVICE_TOKEN_PREFIX = 'nbd_';
export const STAFF_SESSION_PREFIX = 'nbs_';
export const API_KEY_PREFIX = 'nbk_';
export const STEP_UP_PREFIX = 'nbu_';

export const newSecret = (prefix: string) =>
  `${prefix}${randomBytes(32).toString('base64url')}`;

export const hashSecret = (secret: string) =>
  createHash('sha256').update(secret).digest('hex');

export function isSameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** 用途ごとに別の鍵にする。1 つの用途の値を、別の用途の照合に使い回せないように */
function keyFor(
  purpose:
    | 'pin'
    | 'pairing'
    | 'recovery'
    | 'second-factor'
    | 'pay-link'
    | 'guest-link'
    | 'guest-link-code'
    | 'visitor'
    | 'store-verification'
    | 'partner-webhook'
    | 'ai-confirm',
): Buffer {
  if (!env.BUSINESS_TOKEN_SECRET) {
    throw unavailable('NOT_CONFIGURED', 'BUSINESS_TOKEN_SECRET is missing');
  }
  return createHmac('sha256', env.BUSINESS_TOKEN_SECRET)
    .update(purpose)
    .digest();
}

/** いまの秘密の版。秘密を替えるときに、どの行が旧い秘密のままかを見分ける */
export const SECRET_VERSION = 1;

const keyed = (purpose: Parameters<typeof keyFor>[0], text: string) =>
  createHmac('sha256', keyFor(purpose)).update(text).digest('hex');
export const hashPin = (staffId: string, pin: string) =>
  keyed('pin', `${staffId}:${pin}`);
export const hashPairingCode = (code: string) => keyed('pairing', code);
export const hashRecoveryCode = (userId: string, code: string) =>
  keyed('recovery', `${userId}:${code}`);

/**
 * 客が自分の予約（m）・キャンセル待ち（w）を開くページの鍵。DB にはハッシュ（hashSecret）だけを置く。
 *
 * 【設計】乱数ではなく ID から作る。前日の確認や «変更しました» のメールにも同じリンクを書くので、
 * 後から同じ値を作れる必要がある（DB に平文で置くと、漏れた 1 行で他人の予約を取り消せる）。
 */
export const guestLinkToken = (kind: 'm' | 'w', id: string) =>
  `nb${kind}_${createHmac('sha256', keyFor('guest-link')).update(`${kind}:${id}`).digest('base64url')}`;

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/**
 * 通知の URL に使う短いコード（形は shared/domain/guestLink.ts）。長い形と同じく ID から作る。
 * 長い形の先頭を切り出さずに別の用途の値にするのは、短いコードから長い形を推測できないようにするため
 */
export function guestLinkCode(kind: GuestLinkKind, id: string): string {
  const digest = createHmac('sha256', keyFor('guest-link-code'))
    .update(`${kind}:${id}`)
    .digest('hex');
  let rest = BigInt(`0x${digest}`);
  let code = '';
  for (let i = 0; i < LINK_CODE_LENGTH; i++) {
    code += BASE62[Number(rest % 62n)];
    rest /= 62n;
  }
  return `${kind}${code}`;
}

/**
 * 店の本人確認と、知らせの届け先の確かめに使う 6 桁。DB にはハッシュだけを置く。
 * 行の ID から作るので、別の行の番号では通らず、送り先がまだ無い «お試し» の画面にも同じ番号を出せる。
 */
export const verificationCodeOf = (id: string) =>
  String(
    parseInt(keyed('store-verification', `code:${id}`).slice(0, 12), 16) %
      1_000_000,
  ).padStart(6, '0');
export const hashVerificationCode = (id: string, code: string) =>
  keyed('store-verification', `${id}:${code}`);

export const PAY_LINK_PREFIX = 'nbp_';
/**
 * 客の支払いの画面（/pay/:token）の鍵。支払いの ID から毎回同じ値を作る。
 * DB にはハッシュだけを置き、店が «リンクを写す» を押したときや、知らせを送り直すときに作り直せる
 */
export const payLinkToken = (paymentId: string) =>
  `${PAY_LINK_PREFIX}${createHmac('sha256', keyFor('pay-link')).update(paymentId).digest('base64url')}`;

/**
 * POS への通知に付ける署名の秘密（Standard Webhooks の形）。接続の ID と版から作り、DB には版だけを置く。
 * 版を上げれば別の秘密になる
 */
export const partnerWebhookSecret = (connectionId: string, version: number) =>
  `whsec_${createHmac('sha256', keyFor('partner-webhook')).update(`${connectionId}:${version}`).digest('base64')}`;

/**
 * #2281 AI サービスから確定・取消を行うときの確認用コード。直前に提示した内容（予約の内容・金額・規約）から作る。
 * 内容が 1 つでも変われば一致しないため、提示していない内容では確定できない
 */
export const aiConfirmationCode = (summary: string) =>
  keyed('ai-confirm', summary).slice(0, 20);

/** 荒らしを数えるための «同じ相手» の印。IP は個人の情報なので、元に戻せない形でだけ持つ */
export const hashVisitor = (ip: string) => keyed('visitor', ip).slice(0, 24);

/** 人が読み上げて打つコード。0/O・1/I/L のように見間違える字を使わない */
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const newHumanCode = (length: number) =>
  Array.from(
    { length },
    () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
  ).join('');
/** 同じ種からは同じ番号。送り直した申込みが «同じ鍵の、中身の違う申込み» に見えないように */
export const humanCodeFrom = (seed: string, length: number) =>
  Array.from(
    createHash('sha256').update(seed).digest().subarray(0, length),
    (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length],
  ).join('');
export const normalizeHumanCode = (code: string) =>
  code.toUpperCase().replace(/[^0-9A-Z]/g, '');

/** 二段階の秘密を DB に置くときの封。持ち主の ID を混ぜ、別の人の行へ写しても開かない */
export function sealSecret(ownerId: string, secret: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFor('second-factor'), iv);
  cipher.setAAD(Buffer.from(ownerId));
  const body = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}
export function openSecret(ownerId: string, sealed: Uint8Array): Buffer {
  const bytes = Buffer.from(sealed);
  const decipher = createDecipheriv(
    'aes-256-gcm',
    keyFor('second-factor'),
    bytes.subarray(0, 12),
  );
  decipher.setAAD(Buffer.from(ownerId));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
}

/** すぐ当てられる番号（同じ数字・連番）は PIN にできない */
export function isWeakPin(pin: string): boolean {
  const steps = new Set(
    [...pin].slice(1).map((digit, i) => Number(digit) - Number(pin[i])),
  );
  return steps.size === 1 && [0, 1, -1].includes([...steps][0]);
}
