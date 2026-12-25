import {
  CUT,
  emailResult,
  messageIdOf,
  smsResult,
  startProvider,
} from './support/delivery';
import { randomUUID } from 'node:crypto';
import type {
  ReservationDetail,
  ReservationList,
} from '@shared/contracts/booking';
import type { MessageList, MessageSettings } from '@shared/contracts/messaging';
import { defaultText, smsSize } from '@shared/domain/messaging';
import { addDays } from '@shared/domain/serviceDate';
import { guestLinkCode } from '../../src/core/business/secrets';
import { OutboxDispatcher } from '../../src/core/ledger';
import { AlertDeliveryService } from '../../src/v1/business/alerts/alert-delivery.service';
import { AlertSweepService } from '../../src/v1/business/alerts/alert-sweep.service';
import { DeliveryConfig } from '../../src/v1/business/messaging/delivery/delivery-config';
import { PracticeSender } from '../../src/v1/business/messaging/message-sender';
import { RemindersService } from '../../src/v1/business/messaging/reminders.service';
import { startTestApi, type TestApi } from './support/api';
import { createTestStore, DATE, type TestStore } from './support/store';

let api: TestApi;
let store: TestStore;
let provider: Awaited<ReturnType<typeof startProvider>>;
let config: { -readonly [K in keyof DeliveryConfig]: DeliveryConfig[K] };
let accounts: Pick<DeliveryConfig, 'email' | 'sms'>;
beforeAll(async () => {
  api = await startTestApi();
  provider = await startProvider();
  config = api.get(DeliveryConfig);
  config.email!.origin = provider.origin;
  config.sms!.vonage.origin = provider.origin;
  accounts = { email: config.email, sms: config.sms };
});
afterAll(async () => {
  await api?.close();
  await provider?.close();
});
beforeEach(async () => {
  Object.assign(config, accounts);
  provider.reset();
  store = await createTestStore(api, { tables: 6 });
});

/** 待ち時間（店舗の操作の 1 分と、失敗の後の待ち）を飛ばして 1 回だけ処理する */
const step = async () => {
  await api.db
    .$executeRaw`UPDATE booking.outbox SET next_attempt_at = now() WHERE status = 'pending'`;
  return api.get(OutboxDispatcher).drain();
};
const settle = async () => {
  for (let i = 0; i < 8 && (await step()) > 0; i++);
};
const submit = async (
  command: Parameters<TestStore['mutation']>[0],
  serviceDate = DATE,
) => {
  const reply = await store.manager.call(
    'post',
    store.path('/mutations'),
    store.mutation(command, { serviceDate }),
  );
  expect(reply.data.results[0].reason).toBeNull();
};
const byEmail = {
  guestName: '見本 花子',
  guestEmail: 'hanako@example.com',
  guestPhoneE164: '+819000000000',
};
const bySms = { guestName: '見本 太郎', guestPhoneE164: '+819011112222' };
const book = async (
  details: Record<string, string> = byEmail,
  extra: Parameters<TestStore['newReservation']>[0] = {},
  serviceDate = DATE,
) => {
  const command = store.newReservation({ details, ...extra });
  await submit(command, serviceDate);
  return command;
};
const history = async () =>
  (await store.manager.call<MessageList>('get', store.path('/messages'))).data
    .items;
const cases = async () =>
  Object.values((await store.readLedger()).inbox).filter(
    ({ kind }) => kind === 'delivery_failed',
  );
const resend = (body: object, call = store.manager.call) =>
  call('post', store.path('/messages/send'), {
    requestId: randomUUID(),
    ...body,
  });

describe('送信', () => {
  it('メール: 差出人名は店舗名、返信先は店舗のアドレス。短い URL から予約を開ける', async () => {
    await store.manager.call('patch', store.path('/messages/settings'), {
      replyToEmail: 'store@example.com',
    });
    const { id } = await book();
    await settle();
    expect(provider.texts).toHaveLength(0);
    expect(provider.emails).toHaveLength(1);
    const [sent] = provider.emails;
    expect(sent.headers.authorization).toBe('Bearer local-resend-key');
    expect(sent.body).toMatchObject({
      from: 'テスト食堂 <notice@mail.example>',
      to: ['hanako@example.com'],
      reply_to: 'store@example.com',
    });
    const url = `https://nb.example/m/${guestLinkCode('m', id)}`;
    expect(sent.body.text).toContain(url);
    expect(await history()).toMatchObject([
      { status: 'sent', isPractice: false, segments: null, resultMs: null },
    ]);
  });

  it('SMS: 既定の文面は 1 通に収まり、記録の通数と一致する', async () => {
    const { id } = await book(bySms);
    await settle();
    expect(provider.emails).toHaveLength(0);
    const [sent] = provider.texts;
    expect(sent.body).toMatchObject({
      from: 'NANITABEYO',
      to: '819011112222',
      channel: 'sms',
      message_type: 'text',
      webhook_url: 'http://localhost/v1/webhooks/messages/vonage',
    });
    expect(sent.body.text).toContain(`/m/${guestLinkCode('m', id)}`);
    expect(smsSize(sent.body.text).segments).toBe(1);
    expect(await history()).toMatchObject([
      { channel: 'sms', status: 'sent', segments: 1 },
    ]);
  });

  it('許可していない宛先には送信せず、お試しとして記録する', async () => {
    await book({ guestName: '見本', guestEmail: 'someone@other.example' });
    await book(
      { guestName: '見本', guestPhoneE164: '+819099999999' },
      { startMs: store.at(20) },
    );
    await settle();
    expect([provider.emails, provider.texts]).toEqual([[], []]);
    expect(api.get(PracticeSender).read(store.storeId)).toHaveLength(2);
    expect((await history()).map((row) => row.isPractice)).toEqual([
      true,
      true,
    ]);
  });

  it('SMS だけが有効な環境では、メールアドレスがあっても SMS で送信する', async () => {
    config.email = null;
    const settings = await store.manager.call<MessageSettings>(
      'get',
      store.path('/messages/templates'),
    );
    expect(settings.data).toMatchObject({
      isPractice: false,
      practiceChannels: ['email'],
    });
    await book();
    await settle();
    expect(provider.texts).toHaveLength(1);
    expect(provider.emails).toHaveLength(0);
  });

  it('メールだけが有効な環境では、SMS はお試しの記録になる', async () => {
    config.sms = null;
    await book();
    await book(bySms, { startMs: store.at(20) });
    await settle();
    expect(provider.emails).toHaveLength(1);
    expect(provider.texts).toHaveLength(0);
    expect((await history()).map((row) => row.isPractice).sort()).toEqual([
      false,
      true,
    ]);
  });
});

describe('失敗と二重送信の防止', () => {
  const pending = () =>
    api.db.$queryRaw<{ seconds: number; error: string }[]>`
      SELECT extract(epoch FROM next_attempt_at - now())::int AS seconds, last_error AS error
      FROM booking.outbox WHERE store_id = ${store.storeId}::uuid AND topic = 'message.send' AND status = 'pending'`;

  it('メール: 応答が途切れたら同じ番号で依頼し直す（送信サービスが 2 回目を無視する）', async () => {
    provider.answer = async (_, count) => (count === 1 ? CUT : undefined);
    await book();
    await settle();
    expect(provider.emails).toHaveLength(2);
    const keys = provider.emails.map((sent) => sent.headers['idempotency-key']);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[0]).toContain(messageIdOf(provider.emails[0]));
    expect(await history()).toMatchObject([{ status: 'sent' }]);
  });

  it('流量の制限では、送信サービスの指定した時間を待つ', async () => {
    provider.answer = async (_, count) =>
      count === 1
        ? { status: 429, body: {}, headers: { 'retry-after': '120' } }
        : undefined;
    await book(bySms);
    await step();
    let row: Awaited<ReturnType<typeof pending>>[number] | undefined;
    // 送信は、通知を記録した直後に別の処理として始まる
    while (!row?.error) [row] = await pending();
    expect(row.error).toBe('SMS_PROVIDER_BUSY');
    expect(row.seconds).toBeGreaterThan(110);
    expect(row.seconds).toBeLessThanOrEqual(120);
    await settle();
    expect(provider.texts).toHaveLength(2);
    expect(await history()).toMatchObject([{ status: 'sent' }]);
  });

  it('宛先の誤りでは再送信せず、電話での連絡が必要な案件にする', async () => {
    provider.answer = async () => ({
      status: 422,
      body: {
        type: 'https://developer.vonage.com/api-errors/messages#1170',
        title: 'Invalid parameters',
        invalid_parameters: [{ name: 'to', reason: 'invalid' }],
      },
    });
    const { id } = await book(bySms);
    await settle();
    expect(provider.texts).toHaveLength(1);
    expect(await history()).toMatchObject([
      { status: 'failed', error: 'address_invalid' },
    ]);
    expect(await cases()).toMatchObject([
      {
        reservationId: id,
        payload: { code: 'call_guest', messageKind: 'confirmed' },
      },
    ]);
  });

  it('SMS: 結果の分からない依頼は 2 度送信しない。後から到達が分かれば案件を閉じる', async () => {
    provider.answer = async () => CUT;
    await book(bySms);
    await settle();
    expect(provider.texts).toHaveLength(1);
    expect(await history()).toMatchObject([{ status: 'queued' }]);
    // 結果の通知を待つ 10 分が過ぎた
    await api.db
      .$executeRaw`UPDATE booking.messages SET sending_at = now() - interval '11 minutes' WHERE store_id = ${store.storeId}::uuid`;
    await settle();
    expect(provider.texts).toHaveLength(1);
    expect(await history()).toMatchObject([
      { status: 'failed', error: 'result_unknown' },
    ]);
    expect(await cases()).toMatchObject([{ status: 'open' }]);
    await smsResult(api, provider.texts[0], 'delivered');
    expect(await history()).toMatchObject([
      { status: 'delivered', error: null },
    ]);
    expect(await cases()).toMatchObject([{ status: 'done' }]);
  });

  it('SMS: 送信サービスのエラーでは、受け付けられていないので送信し直す', async () => {
    provider.answer = async (_, count) =>
      count === 1
        ? { status: 500, body: { title: 'Internal error' } }
        : undefined;
    await book(bySms);
    await settle();
    expect(provider.texts).toHaveLength(2);
    expect(await history()).toMatchObject([{ status: 'sent' }]);
  });
});

describe('到達結果の受信', () => {
  const sendOne = async (details: Record<string, string> = byEmail) => {
    const { id } = await book(details);
    await settle();
    return {
      id,
      sent: (details === byEmail ? provider.emails : provider.texts)[0],
    };
  };

  it('署名の無い・異なる通知は受け付けない', async () => {
    const { sent } = await sendOne();
    const secret = `whsec_${Buffer.from('another-secret-value').toString('base64')}`;
    const forged = await emailResult(api, sent, 'email.bounced', { secret });
    expect(forged.status).toBe(401);
    const bare = await api.caller()('post', '/v1/webhooks/messages/vonage', {});
    expect(bare.status).toBe(401);
    expect(await history()).toMatchObject([{ status: 'sent' }]);
    config.email = null;
    expect((await emailResult(api, sent, 'email.delivered')).status).toBe(404);
  });

  it('重複と順序の逆転があっても、最後の状態は同じになる', async () => {
    const { sent } = await sendOne();
    const atMs = Date.now() - 5_000;
    for (const type of [
      'email.delivered',
      'email.sent',
      'email.delivered',
      'email.opened',
    ]) {
      const reply = await emailResult(api, sent, type, { atMs });
      expect(reply.status).toBe(200);
    }
    expect(await history()).toMatchObject([
      { status: 'delivered', resultMs: atMs },
    ]);
    await emailResult(api, sent, 'email.complained');
    await emailResult(api, sent, 'email.delivered');
    expect(await history()).toMatchObject([
      { status: 'complained', error: 'blocked_by_guest' },
    ]);
    expect(await cases()).toEqual([]);
  });

  it('送信の完了の記録より先に届いた結果を、上書きしない', async () => {
    provider.answer = async (sent) => {
      await smsResult(api, sent, 'delivered');
      return undefined;
    };
    await sendOne(bySms);
    const [row] = await history();
    expect(row).toMatchObject({ status: 'delivered' });
    expect(row.sentMs).not.toBeNull();
    expect(provider.texts).toHaveLength(1);
  });

  it('未知の番号・別の店舗・別の送信の結果は、どの通知にも反映しない', async () => {
    const { sent } = await sendOne(bySms);
    const other = await createTestStore(api);
    const [messageId] = sent.body.client_ref.split('.');
    for (const extra of [
      { client_ref: `${randomUUID()}.${store.storeId}` },
      { client_ref: `${messageId}.${other.storeId}` },
      { client_ref: 'broken' },
      { client_ref: undefined },
      { message_uuid: 'another-message' },
    ]) {
      const reply = await smsResult(api, sent, 'undeliverable', extra);
      expect(reply.status).toBe(200);
    }
    expect(await history()).toMatchObject([{ status: 'sent' }]);
    expect(await cases()).toEqual([]);
  });

  it('SMS の実際の通数と費用を記録する', async () => {
    const { sent } = await sendOne(bySms);
    await smsResult(api, sent, 'delivered', {
      sms: { count_total: '1' },
      usage: { currency: 'EUR', price: '0.0123' },
    });
    const row = await api.db.messages.findFirstOrThrow({
      where: { store_id: store.storeId },
    });
    expect(row).toMatchObject({ segments: 1, cost_currency: 'EUR' });
    expect(Number(row.cost_milli)).toBe(12);
  });
});

describe('不達の扱い', () => {
  it('予約の確定が不達なら案件にする。同じ通知が重複しても 1 件', async () => {
    const { id } = await book();
    await settle();
    const bounce = { data: { bounce: { type: 'Permanent' } } };
    await emailResult(api, provider.emails[0], 'email.bounced', bounce);
    await emailResult(api, provider.emails[0], 'email.bounced', bounce);
    expect(await history()).toMatchObject([
      { status: 'bounced', error: 'address_unknown' },
    ]);
    expect(await cases()).toMatchObject([
      {
        reservationId: id,
        status: 'open',
        payload: { reason: 'address_unknown' },
      },
    ]);
  });

  it('来店前の確認が不達なら案件にする。来店の時刻を過ぎた予約・取り消した予約は案件にしない', async () => {
    const soon = addDays(DATE, -5);
    const at = (hour: number) => store.at(hour, 0, soon);
    const ids: string[] = [];
    for (const hour of [18, 20]) {
      ids.push((await book(bySms, { startMs: at(hour) }, soon)).id);
    }
    await settle();
    provider.reset();
    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { remind_hours_before: 72 },
    });
    await api.db
      .$executeRaw`UPDATE booking.reservations SET confirmed_at = now() - interval '30 days' WHERE store_id = ${store.storeId}::uuid`;
    await api.get(RemindersService).sweep();
    await settle();
    expect(provider.texts).toHaveLength(2);
    await submit(
      { type: 'reservation.action', id: ids[1], action: 'cancel' },
      soon,
    );
    for (const sent of [...provider.texts]) {
      await smsResult(api, sent, 'undeliverable', {
        error: {
          type: 'https://developer.vonage.com/api-errors/messages#1190',
          title: '1190',
        },
      });
    }
    expect(await cases()).toMatchObject([
      { reservationId: ids[0], payload: { messageKind: 'reminder' } },
    ]);
    // 同じ種類の通知を、修正した宛先へ送信し直せる
    const contact = { phoneE164: '+819011113333' };
    const again = { reservationId: ids[0], kind: 'reminder', contact };
    expect((await resend(again)).status).toBe(200);
    await settle();
    expect(provider.texts.map((sent) => sent.body.to)).toContain(
      '819011113333',
    );
  });

  it('宛先を修正して再送信すると、予約と顧客の連絡先も更新される。二度押しでも 1 通', async () => {
    const { id } = await book();
    await settle();
    await emailResult(api, provider.emails[0], 'email.bounced');
    const before = await api.db.reservations.findUniqueOrThrow({
      where: { id },
    });
    expect(before.guest_id).not.toBeNull();
    const body = {
      reservationId: id,
      requestId: randomUUID(),
      contact: { email: 'correct@example.com' },
    };
    for (let i = 0; i < 2; i++) {
      expect((await resend(body)).status).toBe(200);
    }
    await settle();
    expect(provider.emails.map((sent) => sent.body.to[0])).toEqual([
      'hanako@example.com',
      'correct@example.com',
    ]);
    const after = await api.db.reservations.findUniqueOrThrow({
      where: { id },
      include: { guests: true },
    });
    expect(after.guest_email).toBe('correct@example.com');
    expect(after.guests).toMatchObject({ email: 'correct@example.com' });
    expect(after.guest_phone_e164).toBe('+819000000000');
  });

  it('経路を指定して再送信できる。宛先の無い経路・権限の無い人の修正は断り、連絡先を変えない', async () => {
    const { id } = await book();
    await settle();
    expect((await resend({ reservationId: id, channel: 'sms' })).status).toBe(
      200,
    );
    await settle();
    expect(provider.texts.map((sent) => sent.body.to)).toEqual([
      '819000000000',
    ]);
    const contact = { phoneE164: null };
    const noTarget = await resend({
      reservationId: id,
      channel: 'sms',
      contact,
    });
    expect(noTarget.code).toBe('MESSAGE_NO_CONTACT');
    const viewer = await resend(
      { reservationId: id, contact: { email: 'x@example.com' } },
      store.viewer.call,
    );
    expect(viewer.status).toBe(403);
    const row = await api.db.reservations.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({
      guest_email: 'hanako@example.com',
      guest_phone_e164: '+819000000000',
    });
  });

  it('担当者への通知も実際に送信し、不達ならその宛先を停止する', async () => {
    const recipient = await api.db.alert_recipients.create({
      data: {
        organization_id: store.organizationId,
        store_id: store.storeId,
        email: 'staff@example.com',
        verified_at: new Date(),
        events: [],
        created_by: randomUUID(),
      },
    });
    const { id } = await book({ guestName: '見本 花子' });
    await api.db.inbox_items.create({
      data: {
        store_id: store.storeId,
        kind: 'new',
        reservation_id: id,
        created_at: new Date(Date.now() - 60_000),
      },
    });
    await api.get(AlertSweepService).collect(new Date());
    await api.get(AlertDeliveryService).drain(new Date());
    const [sent] = provider.emails;
    expect(sent.body.to).toEqual(['staff@example.com']);
    expect((await emailResult(api, sent, 'email.bounced')).status).toBe(200);
    expect(
      await api.db.alert_deliveries.findUnique({
        where: { id: messageIdOf(sent) },
      }),
    ).toMatchObject({ status: 'failed', error_code: 'address_unknown' });
    const stopped = await api.db.alert_recipients.findUniqueOrThrow({
      where: { id: recipient.id },
    });
    expect(stopped.stop_reason).toBe('bounced');
  });
});

it('担当者の宛先の確認用コードは、メールで送信したら画面に返さない。送信できない宛先は理由を返す', async () => {
  const add = () =>
    store.manager.call('post', store.path('/alert-settings/recipients'), {
      email: 'staff@example.com',
      events: [],
    });
  const { data } = await add();
  expect(data.mockCode).toBeNull();
  const [, code] = /確認用コード: (\d{6})/.exec(provider.emails[0].body.text)!;
  provider.answer = async () => ({
    status: 422,
    body: { name: 'validation_error', message: 'Invalid `to` field.' },
  });
  const refused = await add();
  expect([refused.status, refused.code]).toEqual([422, 'MESSAGE_REFUSED']);
  const confirmed = await store.manager.call(
    'post',
    store.path(`/alert-settings/recipients/${data.recipient.id}/code`),
    { code },
  );
  expect(confirmed.status).toBe(204);
});

describe('テスト送信', () => {
  const test = (body: object, call = store.manager.call) =>
    call('post', store.path('/messages/test'), {
      kind: 'confirmed',
      language: 'ja',
      ...body,
    });

  it('指定した宛先へ送信し、結果で «実際に送信したか» が分かる', async () => {
    const email = await test({
      ...defaultText('confirmed', 'email', 'ja'),
      to: 'owner@example.com',
    });
    expect(email.data).toEqual({ to: 'owner@example.com', isPractice: false });
    expect(provider.emails[0].body.subject).toMatch(/^【テスト送信】/);
    const sms = await test({
      channel: 'sms',
      body: defaultText('confirmed', 'sms', 'ja').body,
      to: '+819011113333',
    });
    expect(sms.data).toEqual({ to: '+819011113333', isPractice: false });
    expect(smsSize(provider.texts[0].body.text).segments).toBe(1);
    // お客様への通知の記録には含めない。結果の通知が届いても、何も起きない
    expect((await smsResult(api, provider.texts[0], 'delivered')).status).toBe(
      200,
    );
    expect(await history()).toEqual([]);
    const logs = await api.db.audit_logs.findMany({
      where: {
        store_id: store.storeId,
        action: 'message_template.test_sent',
      },
    });
    expect(logs).toHaveLength(2);
    const details = JSON.stringify(logs.map(({ detail }) => detail));
    expect(details).toContain('o***@example.com');
    expect(details).not.toContain('owner@example.com');
  });

  it('宛先の誤り・受け付けられない宛先・1 日の上限を、理由つきで断る', async () => {
    const { body } = defaultText('confirmed', 'sms', 'ja');
    const sms = { channel: 'sms', body };
    expect((await test(sms)).status).toBe(400);
    expect((await test({ ...sms, to: '+81312345678' })).status).toBe(400);
    provider.answer = async () => ({
      status: 422,
      body: { title: '1050', type: 'https://x.example/#1050' },
    });
    const refused = await test({ ...sms, to: '+819011113333' });
    expect([refused.status, refused.code]).toEqual([422, 'MESSAGE_REFUSED']);
    provider.reset();
    await api.db.audit_logs.createMany({
      data: Array.from({ length: 30 }, () => ({
        organization_id: store.organizationId,
        store_id: store.storeId,
        actor_kind: 'member',
        action: 'message_template.test_sent',
        target_type: 'message_template',
      })),
    });
    const limited = await test({ ...sms, to: '+819011113333' });
    expect(limited.code).toBe('MESSAGE_TEST_LIMIT_REACHED');
    expect(provider.texts).toEqual([]);
  });
});

describe('予約の詳細と一覧', () => {
  it('通知の種類・日時・結果と、来店前の確認への回答を返す', async () => {
    const soon = addDays(DATE, -5);
    const at = (hour: number) => store.at(hour, 0, soon);
    const [answered, silent] = [
      await book(bySms, { startMs: at(18) }, soon),
      await book(byEmail, { startMs: at(20) }, soon),
    ];
    // まだ確認を送信していない予約。回答が無くても «未回答» ではない
    await book(bySms, {});
    await settle();
    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { remind_hours_before: 72 },
    });
    await api.db
      .$executeRaw`UPDATE booking.reservations SET confirmed_at = now() - interval '30 days' WHERE store_id = ${store.storeId}::uuid`;
    await api.get(RemindersService).sweep();
    await settle();
    await emailResult(api, provider.emails.at(-1)!, 'email.delivered');
    const key = guestLinkCode('m', answered.id);
    const confirmed = await api.caller()(
      'post',
      `/v1/booking/${key}/reconfirm`,
    );
    expect(confirmed.status).toBeLessThan(300);

    const list = async (guestConfirmation?: string) => {
      const query = new URLSearchParams({
        from: soon,
        to: DATE,
        ...(guestConfirmation ? { guestConfirmation } : {}),
      });
      const { data } = await store.manager.call<ReservationList>(
        'get',
        store.path(`/reservations?${query}`),
      );
      return data.items;
    };
    expect(await list()).toHaveLength(3);
    expect(await list('confirmed')).toMatchObject([
      { id: answered.id, guestConfirmedMs: expect.any(Number) },
    ]);
    expect(await list('unanswered')).toMatchObject([
      {
        id: silent.id,
        guestConfirmedMs: null,
        reminder: { kind: 'reminder', status: 'delivered' },
        lastMessage: { kind: 'reminder', channel: 'email' },
      },
    ]);
    const { data: detail } = await store.viewer.call<ReservationDetail>(
      'get',
      store.path(`/reservations/${silent.id}`),
    );
    expect(detail.messages).toMatchObject([
      {
        kind: 'reminder',
        status: 'delivered',
        recipient: 'h***@example.com',
        resultMs: expect.any(Number),
      },
      { kind: 'confirmed', status: 'sent', resultMs: null },
    ]);
    expect(JSON.stringify(detail.messages)).not.toContain('/m/');
    // 日時を変更した予約は、新しい日時の確認を送信するまで «未回答» に含めない
    await submit(
      {
        type: 'reservation.update',
        id: silent.id,
        changes: { startMs: at(21) },
      },
      soon,
    );
    expect(await list('unanswered')).toEqual([]);
  });
});
