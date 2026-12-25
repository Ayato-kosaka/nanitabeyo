import { Logger } from '@nestjs/common';
import type { MessageChannel } from '@shared/domain/messaging';
import type { MessageError } from '@shared/contracts/messaging';
import { MessageRefused, SendFailed } from '../message-sender';

/** 処理の制限時間（30 秒。core/ledger/outbox.ts）の中で、失敗の記録まで終えられる長さ */
const TIMEOUT_MS = 10_000;
/** 流量の制限に達したとき、送信サービスの指定が無い場合の待ち時間 */
const BUSY_SECONDS = 60;
const MAX_WAIT_SECONDS = 15 * 60;

const logger = new Logger('MessageProvider');

export type ProviderReply = {
  status: number;
  /** JSON でない応答は null */
  body: Record<string, unknown> | null;
  retryAfterSeconds: number | null;
};
/** 応答が無かった。isSent は、依頼が相手に渡った可能性があること */
export class NoReply extends Error {
  constructor(readonly isSent: boolean) {
    super('NO_REPLY');
  }
}

/** 接続できなかったことが確実な失敗。これ以外の通信の失敗は、相手が受け付けた後のことがある */
const NOT_CONNECTED: readonly unknown[] = [
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
];

export async function postJson(
  url: string,
  headers: Record<string, string>,
  body: object,
): Promise<ProviderReply> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    text = await response.text();
  } catch (error) {
    // 例外の文に URL 以外の情報が入ることがあるため、種類だけを使う
    const code = (error as { cause?: { code?: unknown } }).cause?.code;
    throw new NoReply(!NOT_CONNECTED.includes(code));
  }
  return {
    status: response.status,
    body: parse(text),
    retryAfterSeconds: secondsOf(response.headers.get('retry-after')),
  };
}

function parse(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
function secondsOf(header: string | null): number | null {
  const seconds = Number(header ?? NaN);
  return Number.isFinite(seconds) && seconds >= 0
    ? Math.min(Math.ceil(seconds), MAX_WAIT_SECONDS)
    : null;
}

export const busy = (channel: MessageChannel, reply: ProviderReply) =>
  new SendFailed(
    `${channel.toUpperCase()}_PROVIDER_BUSY`,
    Math.max(reply.retryAfterSeconds ?? BUSY_SECONDS, 1),
  );
export const down = (channel: MessageChannel, status: number | null) =>
  new SendFailed(
    `${channel.toUpperCase()}_PROVIDER_${status ?? 'UNREACHABLE'}`,
  );

/**
 * 契約・設定の誤りと上限の超過は、すべてのお客様への通知に影響するため、運営が確認できるようにエラーとして記録する。
 * 記録するのは HTTP の番号と失敗の種類だけ（相手の返答の文には、宛先が入ることがある）
 */
export function refused(
  channel: MessageChannel,
  reason: MessageError,
  { status }: ProviderReply,
  name: unknown,
): MessageRefused {
  if (reason === 'provider_refused') {
    const kind =
      typeof name === 'string' && /^[\w-]{1,60}$/.test(name) ? name : 'unknown';
    logger.error(`MESSAGE_PROVIDER_REFUSED ${channel} ${status} ${kind}`);
  }
  return new MessageRefused(reason);
}
