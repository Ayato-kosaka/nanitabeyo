import { generateKeyPairSync } from 'node:crypto';
import { Logger } from '@nestjs/common';
import {
  MessageRefused,
  type OutgoingMessage,
  SendFailed,
  SendUncertain,
} from '../message-sender';
import { reportOfVonage, sendByVonage } from './vonage-sms';

const account = {
  vonage: {
    applicationId: 'app-1',
    privateKeyPem: generateKeyPairSync('rsa', {
      modulusLength: 2048,
    }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    origin: 'https://provider.invalid',
  },
  from: '819000000000',
  signatureSecret: 'secret',
  webhookUrl: 'https://api.example/v1/webhooks/messages/vonage',
};
const message: OutgoingMessage = {
  id: 'message-1',
  storeId: 'store-1',
  channel: 'sms',
  to: '+819011112222',
  fromName: 'テスト食堂',
  replyTo: null,
  subject: null,
  body: '本文',
};
const reply = (status: number, body: object | string) =>
  jest.spyOn(global, 'fetch').mockResolvedValueOnce(
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
    }),
  );
const failure = () =>
  sendByVonage(account, message).then(
    () => null,
    (error: unknown) => error,
  );
beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation();
});
afterEach(() => jest.restoreAllMocks());

describe('sendByVonage', () => {
  it('結果の通知から通知と店舗を特定できる番号を付ける', async () => {
    const fetch = reply(202, { message_uuid: 'provider-1' });
    expect(await sendByVonage(account, message)).toEqual({
      providerId: 'provider-1',
    });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://provider.invalid/v1/messages');
    expect(JSON.parse(init!.body as string)).toMatchObject({
      to: '819011112222',
      client_ref: 'message-1.store-1',
      webhook_url: account.webhookUrl,
    });
  });

  it('送信サービス自身のエラーと流量の制限は、受け付けられていないので再送信できる', async () => {
    reply(500, { type: 'x', title: 'Internal error' });
    expect(await failure()).toBeInstanceOf(SendFailed);
    reply(429, { title: 'Rate Limit Hit' });
    expect(await failure()).toMatchObject({
      message: 'SMS_PROVIDER_BUSY',
      retryAfterSeconds: 60,
    });
  });

  it('接続できなかったときだけ、通信の失敗を再送信できる', async () => {
    const lost = (code: string) =>
      jest
        .spyOn(global, 'fetch')
        .mockRejectedValueOnce(
          Object.assign(new TypeError('fetch failed'), { cause: { code } }),
        );
    lost('ECONNREFUSED');
    expect(await failure()).toBeInstanceOf(SendFailed);
    lost('ECONNRESET');
    expect(await failure()).toBeInstanceOf(SendUncertain);
    jest
      .spyOn(global, 'fetch')
      .mockRejectedValueOnce(new DOMException('timeout', 'TimeoutError'));
    expect(await failure()).toBeInstanceOf(SendUncertain);
    // 途中の中継が返したエラー。送信サービスが受け付けた後のことがある
    reply(502, '<html>');
    expect(await failure()).toBeInstanceOf(SendUncertain);
  });

  it.each([
    [401, { title: 'Unauthorized' }, 'provider_refused'],
    [
      402,
      { type: 'https://x.example/#1420', title: 'Low' },
      'provider_refused',
    ],
    [
      422,
      { title: 'Invalid', invalid_parameters: [{ name: 'to' }] },
      'address_invalid',
    ],
    [
      422,
      { title: 'Invalid', invalid_parameters: [{ name: 'from' }] },
      'provider_refused',
    ],
  ])('%i %j は、再送信しない', async (status, body, reason) => {
    reply(status, body);
    const error = await failure();
    expect(error).toBeInstanceOf(MessageRefused);
    expect((error as MessageRefused).reason).toBe(reason);
  });
});

describe('reportOfVonage', () => {
  const status = (extra: object) => ({
    message_uuid: 'provider-1',
    client_ref: 'message-1.store-1',
    timestamp: '2026-12-25T00:00:00.000Z',
    status: 'delivered',
    ...extra,
  });
  const undeliverable = (code: number) =>
    reportOfVonage(
      status({
        status: 'undeliverable',
        error: {
          type: `https://developer.vonage.com/api-errors/messages#${code}`,
          title: code,
        },
      }),
    );

  it('到達・通数・費用を読み取る', () => {
    expect(
      reportOfVonage(
        status({
          sms: { count_total: '2' },
          usage: { currency: 'EUR', price: '0.0333' },
        }),
      ),
    ).toEqual({
      channel: 'sms',
      messageId: 'message-1',
      storeId: 'store-1',
      providerId: 'provider-1',
      atMs: Date.parse('2026-12-25T00:00:00.000Z'),
      status: 'delivered',
      reason: null,
      segments: 2,
      cost: { milli: 33, currency: 'EUR' },
    });
  });

  it.each([
    [1170, 'address_unknown'],
    [1240, 'blocked_by_guest'],
    [1120, 'provider_refused'],
    [1260, 'unreachable'],
  ])('%i → %s', (code, reason) => {
    expect(undeliverable(code)).toMatchObject({ status: 'bounced', reason });
  });

  it('受信した SMS・当社の番号の無い通知は無視する', () => {
    expect(
      reportOfVonage({ message_uuid: 'x', text: 'こんにちは' }),
    ).toBeNull();
    expect(reportOfVonage(status({ client_ref: undefined }))).toBeNull();
    expect(reportOfVonage(status({ status: 'constructor' }))).toBeNull();
  });

  it('未来の時刻・読み取れない時刻は、受信した時刻にする', () => {
    const now = Date.now();
    for (const timestamp of ['2999-01-01T00:00:00Z', 'x', undefined]) {
      const atMs = reportOfVonage(status({ timestamp }))!.atMs;
      expect(Math.abs(atMs - now)).toBeLessThan(5_000);
    }
  });
});
