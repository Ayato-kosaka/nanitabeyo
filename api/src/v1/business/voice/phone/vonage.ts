import {
  createHash,
  createHmac,
  createPrivateKey,
  randomUUID,
  sign,
} from 'node:crypto';
import { LINE_PATH } from '@shared/contracts/voice';
import { isSameText } from '../../../../core/business/secrets';
import { LINE_CONTENT_TYPE } from '../live/call-line';

/**
 * #2194 電話の会社（Vonage）との約束。署名の確かめ方・通話の進め方（NCCO）・番号の書き方。
 */

/** 通話をどう進めるか。上から順に実行される */
export type Ncco = readonly NccoAction[];
type NccoAction =
  | { action: 'talk'; text: string; language: 'ja-JP' }
  | {
      action: 'connect';
      endpoint: readonly [
        | {
            type: 'websocket';
            uri: string;
            'content-type': string;
            headers: Record<string, string>;
          }
        | { type: 'phone'; number: string },
      ];
      from?: string;
      timeout?: number;
      eventType?: 'synchronous';
      eventUrl?: readonly [string];
    };

/** 店の人の電話を鳴らす長さ。これより長いと、留守番電話が先に出る */
const RING_SECONDS = 20;

export const talk = (text: string): NccoAction => ({
  action: 'talk',
  text,
  language: 'ja-JP',
});

/** AI とつなぐ */
export const connectToAi = (
  baseUrl: string,
  callId: string,
  ticket: string,
): NccoAction => ({
  action: 'connect',
  endpoint: [
    {
      type: 'websocket',
      uri: `${baseUrl.replace(/^http/, 'ws')}${LINE_PATH}/${callId}`,
      'content-type': LINE_CONTENT_TYPE,
      // 最初の知らせに、このまま入って届く
      headers: { ticket },
    },
  ],
});

/** 店の人の電話を鳴らす。出なければ、結果の通知への返事で «出られない» と伝える */
export const connectToStaff = (options: {
  baseUrl: string;
  callId: string;
  fromE164: string;
  toE164: string;
}): NccoAction => ({
  action: 'connect',
  from: options.fromE164.slice(1),
  endpoint: [{ type: 'phone', number: options.toE164.slice(1) }],
  timeout: RING_SECONDS,
  eventType: 'synchronous',
  eventUrl: [
    `${options.baseUrl}/v1/webhooks/vonage/transfer/${options.callId}`,
  ],
});

/** 転送の結果のうち、店の人が出なかったもの */
export const NOT_ANSWERED: readonly string[] = [
  'timeout',
  'failed',
  'rejected',
  'unanswered',
  'busy',
  'cancelled',
];

/** `819012345678` → `+819012345678`。非通知・国外の番号ではない文字は null */
export function toE164(number: string | undefined): string | null {
  const digits = number?.replace(/^\+/, '') ?? '';
  return /^[1-9]\d{6,14}$/.test(digits) ? `+${digits}` : null;
}

const MAX_AGE_SECONDS = 5 * 60;
const decode = (part: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(
      Buffer.from(part, 'base64url').toString('utf8'),
    );
    return typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

/** 通知が本物か。署名・時刻・本文のハッシュの全部が合うこと */
export function isSignedByVonage(
  authorization: string | undefined,
  rawBody: Buffer,
  secret: string,
  nowMs = Date.now(),
): boolean {
  const [head, body, signature, ...rest] =
    /^Bearer (.+)$/.exec(authorization ?? '')?.[1].split('.') ?? [];
  if (!head || !body || !signature || rest.length > 0) return false;
  const expected = createHmac('sha256', secret)
    .update(`${head}.${body}`)
    .digest('base64url');
  if (decode(head)?.alg !== 'HS256' || !isSameText(signature, expected))
    return false;
  const claims = decode(body);
  const issuedAt = claims?.iat;
  const hash = claims?.payload_hash;
  return (
    typeof issuedAt === 'number' &&
    Math.abs(nowMs / 1000 - issuedAt) <= MAX_AGE_SECONDS &&
    typeof hash === 'string' &&
    isSameText(
      hash.toLowerCase(),
      createHash('sha256').update(rawBody).digest('hex'),
    )
  );
}

export type VonageAccount = {
  applicationId: string;
  privateKeyPem: string;
  origin: string;
};

/** 話している通話を、別の進め方（NCCO）へ移す */
export async function redirectCall(
  account: VonageAccount,
  providerCallId: string,
  ncco: Ncco,
): Promise<void> {
  const response = await fetch(
    `${account.origin}/v1/calls/${encodeURIComponent(providerCallId)}`,
    {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${accessTokenOf(account)}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        action: 'transfer',
        destination: { type: 'ncco', ncco },
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    },
  );
  if (!response.ok) throw new Error(`VONAGE_${response.status}`);
}

/** API の認証に使う JWT。有効なのは 1 分間 */
export function accessTokenOf({
  applicationId,
  privateKeyPem,
}: VonageAccount): string {
  const issuedAt = Math.floor(Date.now() / 1000);
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const text = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
    application_id: applicationId,
    iat: issuedAt,
    exp: issuedAt + 60,
    jti: randomUUID(),
  })}`;
  const signature = sign(
    'RSA-SHA256',
    Buffer.from(text),
    createPrivateKey(privateKeyPem),
  );
  return `${text}.${signature.toString('base64url')}`;
}
