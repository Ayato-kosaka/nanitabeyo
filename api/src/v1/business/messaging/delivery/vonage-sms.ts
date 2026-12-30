import type { MessageError } from '@shared/contracts/messaging';
import { z } from 'zod';
import { accessTokenOf } from '../../voice/phone/vonage';
import {
  type OutgoingMessage,
  SendUncertain,
  type SentMessage,
} from '../message-sender';
import type { SmsAccount } from './delivery-config';
import { type DeliveryReport, eventTimeOf } from './delivery-report';
import { busy, down, NoReply, postJson, refused } from './provider-request';

/**
 * #2267 SMS の送信サービス（Vonage Messages API）との送受信。仕様: https://developer.vonage.com/api/messages
 *
 * 【設計】同じ依頼の 2 回目を無視させる方法が無い。受け付けられたかどうかが分からない失敗は SendUncertain にし、
 * 呼び出す側は再送信をせずに到達結果の通知を待つ。
 */
export async function sendByVonage(
  account: SmsAccount,
  message: OutgoingMessage,
): Promise<SentMessage> {
  const reply = await postJson(
    `${account.vonage.origin}/v1/messages`,
    { authorization: `Bearer ${accessTokenOf(account.vonage)}` },
    {
      message_type: 'text',
      channel: 'sms',
      from: account.from,
      to: message.to.replace(/^\+/, ''),
      text: message.body,
      client_ref: `${message.id}.${message.storeId}`,
      webhook_url: account.webhookUrl,
      webhook_version: 'v1',
      sms: { encoding_type: 'auto' },
    },
  ).catch((error: unknown) => {
    if (!(error instanceof NoReply)) throw error;
    if (error.isSent) throw new SendUncertain('SMS_PROVIDER_NO_REPLY');
    throw down('sms', null);
  });
  const { status, body } = reply;
  if (status >= 200 && status < 300) {
    const id = body?.message_uuid;
    return { providerId: typeof id === 'string' ? id : null };
  }
  if (status === 429) throw busy('sms', reply);
  if (status === 408 || status >= 500) {
    // 送信サービス自身が返したエラー（title がある）は、受け付けていない。途中の中継が返したものは、判断できない
    if (typeof body?.title === 'string') throw down('sms', status);
    throw new SendUncertain(`SMS_PROVIDER_${status}`);
  }
  const wrong = z
    .array(z.object({ name: z.string() }))
    .safeParse(body?.invalid_parameters);
  const isAddressWrong =
    wrong.success && wrong.data.some(({ name }) => name === 'to');
  throw refused(
    'sms',
    isAddressWrong
      ? 'address_invalid'
      : (reasonOf(codeOf(body)) ?? 'provider_refused'),
    reply,
    codeOf(body),
  );
}

const statusSchema = z.object({
  message_uuid: z.string().max(200).optional(),
  client_ref: z.string().optional(),
  timestamp: z.string().optional(),
  status: z.string(),
  error: z
    .object({
      type: z.string().optional(),
      title: z.union([z.string(), z.number()]).optional(),
    })
    .optional(),
  usage: z
    .object({ currency: z.string().length(3), price: z.coerce.number() })
    .optional(),
  sms: z
    .object({ count_total: z.coerce.number().int().min(1).max(100) })
    .optional()
    .catch(undefined),
});
/** 受信した SMS など、送信の結果でない通知は null */
export function reportOfVonage(input: unknown): DeliveryReport | null {
  const parsed = statusSchema.safeParse(input);
  if (!parsed.success) return null;
  const { client_ref, status, error, usage, sms, ...rest } = parsed.data;
  const [messageId, storeId] = client_ref?.split('.') ?? [];
  const result = RESULTS.get(status);
  if (!result || !messageId || !storeId) return null;
  return {
    channel: 'sms',
    messageId,
    storeId,
    providerId: rest.message_uuid ?? null,
    atMs: eventTimeOf(rest.timestamp),
    status: result,
    reason:
      result === 'bounced'
        ? (reasonOf(codeOf(error ?? null)) ?? 'unreachable')
        : null,
    segments: sms?.count_total,
    cost: usage && {
      milli: Math.round(usage.price * 1000),
      currency: usage.currency,
    },
  };
}
const RESULTS: ReadonlyMap<string, DeliveryReport['status']> = new Map([
  ['submitted', 'sent'],
  ['delivered', 'delivered'],
  ['read', 'delivered'],
  ['undeliverable', 'bounced'],
  ['rejected', 'bounced'],
]);

/** エラーの番号。`https://developer.vonage.com/api-errors/messages#1190` の末尾、または title に入る */
function codeOf(
  error: { type?: unknown; title?: unknown } | null,
): string | null {
  const textOf = (value: unknown) =>
    typeof value === 'string' || typeof value === 'number' ? `${value}` : '';
  return (
    /#(\d{3,5})$/.exec(textOf(error?.type))?.[1] ??
    /^\d{3,5}$/.exec(textOf(error?.title))?.[0] ??
    null
  );
}
/** 仕様: https://developer.vonage.com/en/api-errors/messages。ここに無い番号は、圏外など一時的な不達とみなす */
const REASONS: Partial<Record<MessageError, readonly number[]>> = {
  address_unknown: [1040, 1170, 1190, 1300],
  address_invalid: [1430],
  // 受信拒否と、契約・機種の都合で受信できない電話番号
  blocked_by_guest: [1050, 1240, 1270, 1280, 1290, 1310],
  // 当社の契約・送信元・本文に対する制限
  provider_refused: [
    1060, 1070, 1080, 1120, 1140, 1160, 1210, 1282, 1420, 1460, 1461, 1470,
    1472, 1473, 1474, 1475, 1476, 1480, 1481, 1482, 1483, 1484,
  ],
};
const reasonOf = (code: string | null): MessageError | null =>
  (Object.entries(REASONS).find(([, codes]) =>
    codes.includes(Number(code)),
  )?.[0] as MessageError | undefined) ?? null;
