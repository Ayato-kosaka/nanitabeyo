import { Logger } from '@nestjs/common';
import { signWebhook } from '../../../partner/webhook-sender';
import {
  MessageRefused,
  type OutgoingMessage,
  SendFailed,
} from '../message-sender';
import {
  isSignedByResend,
  reportOfResend,
  sendByResend,
  senderOf,
} from './resend';

const account = {
  apiKey: 'key',
  from: 'notice@mail.example',
  webhookSecret: 'whsec_x',
  origin: 'https://provider.invalid',
};
const message: OutgoingMessage = {
  id: 'message-1',
  storeId: 'store-1',
  channel: 'email',
  to: 'guest@example.com',
  fromName: 'テスト食堂',
  replyTo: null,
  subject: '件名',
  body: '本文',
  isDemo: false,
};
const reply = (
  status: number,
  body: object | string,
  headers?: Record<string, string>,
) =>
  jest.spyOn(global, 'fetch').mockResolvedValueOnce(
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers,
    }),
  );
const failure = () =>
  sendByResend(account, message).then(
    () => null,
    (error: unknown) => error,
  );
let log: jest.SpyInstance;
beforeEach(() => {
  log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
});
afterEach(() => jest.restoreAllMocks());

describe('senderOf', () => {
  it.each([
    ['テスト食堂', 'テスト食堂 <a@b.example>'],
    ['Bar "A" <x@y.example>, B', 'Bar A x y.example B <a@b.example>'],
    ['改行\r\nBcc: z', '改行 Bcc z <a@b.example>'],
    ['<>', 'a@b.example'],
  ])('%j → %s', (name, expected) => {
    expect(senderOf(name, 'a@b.example')).toBe(expected);
  });
});

describe('sendByResend', () => {
  it('宛先が変わると、別の 1 通として扱われる番号になる', async () => {
    const keys: unknown[] = [];
    for (const to of [
      'guest@example.com',
      'guest@example.com',
      'x@example.com',
    ]) {
      const fetch = reply(200, { id: 'provider-1' });
      const sent = await sendByResend(account, { ...message, to });
      expect(sent).toEqual({ providerId: 'provider-1' });
      const [, init] = fetch.mock.calls.at(-1)!;
      keys.push((init!.headers as Record<string, string>)['idempotency-key']);
    }
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(keys.join()).not.toContain('example.com');
  });

  it('同じ番号で内容の異なる 2 回目は、1 回目が受け付けられている', async () => {
    reply(409, { name: 'invalid_idempotent_request' });
    expect(await sendByResend(account, message)).toEqual({ providerId: null });
  });

  it.each([
    [429, { name: 'rate_limit_exceeded' }, 'EMAIL_PROVIDER_BUSY'],
    [409, { name: 'concurrent_idempotent_requests' }, 'EMAIL_PROVIDER_409'],
    [500, {}, 'EMAIL_PROVIDER_500'],
    [503, '<html>', 'EMAIL_PROVIDER_503'],
  ])('%i %j は、時間を置いて再送信する', async (status, body, code) => {
    reply(status, body);
    const error = await failure();
    expect(error).toBeInstanceOf(SendFailed);
    expect((error as Error).message).toBe(code);
  });

  it.each([
    [401, { name: 'missing_api_key' }, 'provider_refused'],
    [403, { name: 'invalid_api_key' }, 'provider_refused'],
    [429, { name: 'monthly_quota_exceeded' }, 'provider_refused'],
    [
      422,
      { name: 'validation_error', message: 'Invalid `to` field.' },
      'address_invalid',
    ],
    [
      422,
      { name: 'invalid_from_address', message: 'Invalid `from` field.' },
      'provider_refused',
    ],
  ])('%i %j は、再送信しない', async (status, body, reason) => {
    reply(status, body);
    const error = await failure();
    expect(error).toBeInstanceOf(MessageRefused);
    expect((error as MessageRefused).reason).toBe(reason);
    // 契約と設定の誤りだけを、運営に知らせる。宛先・本文・送信サービスの返答の文は記録しない
    expect(log).toHaveBeenCalledTimes(reason === 'provider_refused' ? 1 : 0);
    expect(log.mock.calls.join()).not.toMatch(/guest@|本文|Invalid/);
  });

  it('通信の失敗の記録に、宛先と本文が入らない', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockRejectedValueOnce(new Error('guest@example.com 本文'));
    const error = await failure();
    expect(error).toBeInstanceOf(SendFailed);
    expect(String((error as Error).stack)).not.toMatch(/guest@|本文/);
  });
});

describe('isSignedByResend', () => {
  const secret = `whsec_${Buffer.from('a-secret-value').toString('base64')}`;
  const body = Buffer.from('{"a":1}');
  const at = 1_800_000_000;
  const signature = signWebhook(secret, 'evt', at, body.toString());
  const headers = { id: 'evt', timestamp: String(at), signature };
  const check = (change: Partial<typeof headers>, raw = body, seconds = at) =>
    isSignedByResend({ ...headers, ...change }, raw, secret, seconds * 1000);

  it('本文・番号・時刻のどれかが異なれば受け付けない', () => {
    expect(check({})).toBe(true);
    // 秘密の値を交換している間は、署名が 2 つ届く
    expect(check({ signature: `v1,AAAA ${signature}` })).toBe(true);
    expect(check({ id: 'other' })).toBe(false);
    expect(check({ timestamp: String(at + 1) })).toBe(false);
    expect(check({ timestamp: 'x' })).toBe(false);
    expect(check({ signature: undefined })).toBe(false);
    expect(check({}, Buffer.from('{"a":2}'))).toBe(false);
    expect(check({}, body, at + 301)).toBe(false);
  });
});

describe('reportOfResend', () => {
  const event = (type: string, data: object = {}) => ({
    type,
    created_at: '2026-12-25T00:00:00.000Z',
    data: {
      email_id: 'provider-1',
      tags: { message_id: 'message-1', store_id: 'store-1' },
      ...data,
    },
  });

  it.each([
    ['email.sent', 'sent', null],
    ['email.delivered', 'delivered', null],
    ['email.bounced', 'bounced', 'address_unknown'],
    ['email.suppressed', 'bounced', 'address_unknown'],
    ['email.complained', 'complained', 'blocked_by_guest'],
    ['email.failed', 'failed', 'provider_refused'],
  ])('%s → %s', (type, status, reason) => {
    expect(reportOfResend(event(type))).toEqual({
      channel: 'email',
      messageId: 'message-1',
      storeId: 'store-1',
      providerId: 'provider-1',
      atMs: Date.parse('2026-12-25T00:00:00.000Z'),
      status,
      reason,
    });
  });

  it('一時的な不達は、宛先の誤りと区別する', () => {
    const report = reportOfResend(
      event('email.bounced', { bounce: { type: 'Transient' } }),
    );
    expect(report).toMatchObject({ status: 'bounced', reason: 'unreachable' });
  });

  it('扱わない種類・当社の番号の無い通知・壊れた本文は無視する', () => {
    expect(reportOfResend(event('email.opened'))).toBeNull();
    expect(reportOfResend(event('constructor'))).toBeNull();
    expect(reportOfResend(event('email.bounced', { tags: {} }))).toBeNull();
    expect(reportOfResend(null)).toBeNull();
  });
});
