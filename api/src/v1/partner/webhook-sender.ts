import { createHmac } from 'node:crypto';
import * as http from 'node:http';
import * as https from 'node:https';
import { Injectable } from '@nestjs/common';
import { env } from '../../core/config/env';
import { isBlockedIpAddress } from '../../core/safe-fetch/ip-guard';
import { NodeSafeFetchTransport } from '../../core/safe-fetch/node-safe-fetch.transport';

const TIMEOUT_MS = 10_000;

/** Standard Webhooks（https://www.standardwebhooks.com）の署名 */
export function signWebhook(
  secret: string,
  id: string,
  timestamp: number,
  body: string,
): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const digest = createHmac('sha256', key)
    .update(`${id}.${timestamp}.${body}`)
    .digest('base64');
  return `v1,${digest}`;
}

/** HTTP の番号。つながらない・時間切れ・許していない宛先は文字で返す */
export type SendResult =
  | { status: number }
  | { error: 'unreachable' | 'timeout' | 'address_not_allowed' };

const allowsLocal = () =>
  env.API_NODE_ENV !== 'production' &&
  env.PARTNER_WEBHOOK_ALLOW_LOCAL === 'true';

/**
 * #2194 POS のサーバーへ通知を 1 通送る。
 *
 * 【設計】宛先は店舗が画面で入れた URL。名前解決した IP をすべて確かめ、確かめた IP へそのまま
 * つなぐ（確かめた後に別の IP へ向け直されると、当社の内側のネットワークへ届いてしまう）。
 * 転送（3xx）は追わない。
 */
@Injectable()
export class WebhookSender {
  constructor(private readonly transport: NodeSafeFetchTransport) {}

  async send(
    target: string,
    secret: string,
    id: string,
    body: string,
  ): Promise<SendResult> {
    const url = new URL(target);
    const isLocal = allowsLocal() && url.hostname === 'localhost';
    if (url.protocol !== 'https:' && !isLocal) {
      return { error: 'address_not_allowed' };
    }
    let addresses: { address: string; family: number }[];
    try {
      addresses = await this.transport.lookupAll(url.hostname);
    } catch {
      return { error: 'unreachable' };
    }
    const isBlocked = addresses.some(({ address }) =>
      isBlockedIpAddress(address),
    );
    if (addresses.length === 0) return { error: 'unreachable' };
    if (isBlocked && !isLocal) return { error: 'address_not_allowed' };
    const timestamp = Math.floor(Date.now() / 1000);
    return post(url, addresses[0], body, {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(body)),
      'user-agent': 'reservation-book-webhook/1',
      'webhook-id': id,
      'webhook-timestamp': String(timestamp),
      'webhook-signature': signWebhook(secret, id, timestamp, body),
    });
  }
}

function post(
  url: URL,
  pinned: { address: string; family: number },
  body: string,
  headers: Record<string, string>,
): Promise<SendResult> {
  const { request } = url.protocol === 'https:' ? https : http;
  return new Promise((resolve) => {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const req = request(
      url,
      {
        method: 'POST',
        headers,
        signal,
        agent: false,
        lookup: (_hostname, options, callback) =>
          options.all
            ? callback(null, [pinned])
            : callback(null, pinned.address, pinned.family),
      },
      (response) => {
        // 本文は読まない。残すのは番号だけ
        response.resume();
        resolve({ status: response.statusCode ?? 0 });
      },
    );
    req.on('error', () =>
      resolve({ error: signal.aborted ? 'timeout' : 'unreachable' }),
    );
    req.end(body);
  });
}
