import { createHash } from 'node:crypto';
import type { MessageError } from '@shared/contracts/messaging';
import { cutText } from '@shared/domain/storableText';
import { z } from 'zod';
import { isSameText } from '../../../../core/business/secrets';
import { signWebhook } from '../../../partner/webhook-sender';
import type { OutgoingMessage, SentMessage } from '../message-sender';
import type { EmailAccount } from './delivery-config';
import { type DeliveryReport, eventTimeOf } from './delivery-report';
import { busy, down, NoReply, postJson, refused } from './provider-request';

/**
 * #2267 メールの送信サービス（Resend）との送受信。仕様: https://resend.com/docs/api-reference/emails/send-email
 */

/** 差出人名は「名前 <アドレス>」の形で渡す。区切りに使われる文字と制御文字を、空白にする */
export function senderOf(name: string, address: string): string {
  const safe = cutText(
    name
      .replace(/[\p{Cc}\p{Cf}<>"(),:;@[\]\\]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
    80,
  );
  return safe === '' ? address : `${safe} <${address}>`;
}

/**
 * 同じ 1 通を 2 度依頼しても、相手は 1 通だけを送信する（24 時間有効）。
 * 宛先が修正された後の送信は別の 1 通として扱われるよう、宛先のハッシュを加える
 */
const idempotencyKeyOf = ({ id, to }: OutgoingMessage) =>
  `${id}/${createHash('sha256').update(to).digest('hex').slice(0, 16)}`;

/** 契約の上限に達した。1 日・1 か月の単位で解除されるため、数分後の再送信では成功しない */
const QUOTA = ['daily_quota_exceeded', 'monthly_quota_exceeded'];

export async function sendByResend(
  account: EmailAccount,
  message: OutgoingMessage,
): Promise<SentMessage> {
  const reply = await postJson(
    `${account.origin}/emails`,
    {
      authorization: `Bearer ${account.apiKey}`,
      'idempotency-key': idempotencyKeyOf(message),
    },
    {
      from: senderOf(message.fromName, account.from),
      to: [message.to],
      subject: message.subject ?? '',
      text: message.body,
      ...(message.replyTo ? { reply_to: message.replyTo } : {}),
      tags: [
        { name: 'message_id', value: message.id },
        { name: 'store_id', value: message.storeId },
      ],
    },
  ).catch((error: unknown) => {
    if (error instanceof NoReply) throw down('email', null);
    throw error;
  });
  const { status, body } = reply;
  const name = body?.name;
  if (status >= 200 && status < 300) {
    return { providerId: typeof body?.id === 'string' ? body.id : null };
  }
  // 1 回目の依頼が受け付けられた後に、店舗の情報などが変わって内容が変わった。1 通目が送信されている
  if (status === 409 && name === 'invalid_idempotent_request') {
    return { providerId: null };
  }
  if (status === 429 && !QUOTA.includes(String(name))) {
    throw busy('email', reply);
  }
  if (status === 409 || status === 408 || status >= 500) {
    throw down('email', status);
  }
  const isAddressWrong =
    (status === 400 || status === 422) && /`to`/.test(String(body?.message));
  throw refused(
    'email',
    isAddressWrong ? 'address_invalid' : 'provider_refused',
    reply,
    name,
  );
}

const MAX_AGE_SECONDS = 5 * 60;
/** 通知が本物か（Svix の署名。Standard Webhooks と同じ計算） */
export function isSignedByResend(
  headers: { id?: string; timestamp?: string; signature?: string },
  rawBody: Buffer,
  secret: string,
  nowMs = Date.now(),
): boolean {
  const { id, timestamp, signature } = headers;
  const sentAt = Number(timestamp);
  if (!id || !signature || !Number.isInteger(sentAt)) return false;
  if (Math.abs(nowMs / 1000 - sentAt) > MAX_AGE_SECONDS) return false;
  const expected = signWebhook(secret, id, sentAt, rawBody.toString('utf8'));
  // 秘密の値を交換している間は、新旧 2 つの署名が空白で区切られて届く
  return signature.split(' ').some((one) => isSameText(one, expected));
}

const eventSchema = z.object({
  type: z.string(),
  created_at: z.string().optional(),
  data: z.object({
    email_id: z.string().max(200).optional(),
    tags: z.record(z.string()).optional(),
    bounce: z.object({ type: z.string().optional() }).optional(),
  }),
});
/** 開封・クリックなど、扱わない種類の通知は null */
export function reportOfResend(input: unknown): DeliveryReport | null {
  const parsed = eventSchema.safeParse(input);
  if (!parsed.success) return null;
  const { type, created_at, data } = parsed.data;
  const result = RESULTS.get(type);
  const { message_id: messageId, store_id: storeId } = data.tags ?? {};
  if (!result || !messageId || !storeId) return null;
  const isTemporary =
    type === 'email.bounced' &&
    data.bounce?.type !== undefined &&
    data.bounce.type !== 'Permanent';
  return {
    channel: 'email',
    messageId,
    storeId,
    providerId: data.email_id ?? null,
    atMs: eventTimeOf(created_at),
    status: result.status,
    reason: isTemporary ? 'unreachable' : result.reason,
  };
}
const RESULTS: ReadonlyMap<
  string,
  { status: DeliveryReport['status']; reason: MessageError | null }
> = new Map([
  ['email.sent', { status: 'sent', reason: null }],
  ['email.delivered', { status: 'delivered', reason: null }],
  ['email.bounced', { status: 'bounced', reason: 'address_unknown' }],
  // 過去に不達または苦情のあった宛先のため、送信サービスが送信しなかった
  ['email.suppressed', { status: 'bounced', reason: 'address_unknown' }],
  ['email.complained', { status: 'complained', reason: 'blocked_by_guest' }],
  ['email.failed', { status: 'failed', reason: 'provider_refused' }],
]);
