import { randomUUID } from 'node:crypto';
import type { MessageList, MessageSettings } from '@shared/contracts/messaging';
import type { LedgerState } from '@shared/domain/ledger/types';
import { defaultText } from '@shared/domain/messaging';
import { addDays, toServiceTime } from '@shared/domain/serviceDate';
import { BusinessTransaction, type Tx } from '../../src/core/business';
import {
  guestLinkCode,
  guestLinkToken,
  hashSecret,
} from '../../src/core/business/secrets';
import { LedgerWriter, OutboxDispatcher } from '../../src/core/ledger';
import {
  MessageRefused,
  MessageSender,
  type PracticeSender,
} from '../../src/v1/business/messaging/message-sender';
import { GuestCallRequests } from '../../src/v1/business/messaging/guest-call-requests';
import { RemindersService } from '../../src/v1/business/messaging/reminders.service';
import {
  type Announce,
  PaymentNotices,
} from '../../src/v1/business/payments/payment-notices';
import type { PaymentRecord } from '../../src/v1/business/payments/payments.store';
import { startTestApi, type TestApi } from './support/api';
import {
  createTestStore,
  DATE,
  passSecondFactor,
  type TestStore,
} from './support/store';

const SLOT_MS = 15 * 60_000;
let api: TestApi;
let store: TestStore;
let box: PracticeSender;
beforeAll(async () => {
  api = await startTestApi();
  box = api.get<PracticeSender>(MessageSender);
});
afterAll(() => api?.close());
beforeEach(async () => {
  store = await createTestStore(api, { tables: 6 });
});
afterEach(() => jest.restoreAllMocks());

/** 店の人の操作は 1 分待って送るので、待ち時間を飛ばしてから送る */
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await api.db
      .$executeRaw`UPDATE booking.outbox SET next_attempt_at = now() WHERE status = 'pending'`;
    if ((await api.get(OutboxDispatcher).drain()) === 0) return;
  }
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
const guest = {
  guestName: '見本 花子',
  guestEmail: 'hanako@example.com',
  guestPhoneE164: '+819000000000',
};
const book = async (
  extra: Parameters<TestStore['newReservation']>[0] = {},
  serviceDate = DATE,
) => {
  const command = store.newReservation({ details: guest, ...extra });
  await submit(command, serviceDate);
  return command;
};
const mails = () => box.read(store.storeId);
const history = async (query = '', call = store.manager.call) =>
  (await call<MessageList>('get', store.path(`/messages${query}`))).data.items;
const kinds = async () => (await history()).map(({ kind }) => kind).reverse();

describe('予約の動きを客に知らせる', () => {
  it('確定・変更・取消が 1 通ずつ届き、URL から予約を開ける', async () => {
    const { id, code } = await book();
    await settle();
    const [mail] = mails();
    expect(mail).toMatchObject({ channel: 'email', to: guest.guestEmail });
    expect(mail.subject).toContain('テスト食堂');
    expect(mail.body).toContain(code);
    const token = guestLinkCode('m', id);
    expect(token).toMatch(/^m[0-9A-Za-z]{11}$/);
    expect(mail.body).toContain(`/m/${token}`);
    // 短い URL と、以前に送信した長い URL の、どちらからも同じ予約が開く
    const opened = async (key: string) =>
      (await api.caller()('get', `/v1/booking/${key}`)).data;
    expect(await opened(token)).toMatchObject({ code });
    const long = guestLinkToken('m', id);
    expect(await opened(long)).toEqual(await opened(token));
    const row = await api.db.reservations.findUniqueOrThrow({ where: { id } });
    expect(row.manage_token_hash).toBe(hashSecret(long));

    await submit({
      type: 'reservation.update',
      id,
      changes: { startMs: store.at(19), partySize: 3 },
    });
    await settle();
    await submit({ type: 'reservation.action', id, action: 'cancel' });
    await settle();
    expect(await kinds()).toEqual(['confirmed', 'changed', 'cancelled']);
    // 記録には鍵も宛先も丸ごとは残さない
    const kept = JSON.stringify(await history());
    expect(kept).not.toContain(token);
    expect(kept).not.toContain(guest.guestEmail);
    expect(kept).toContain('h***@example.com');
  });

  it('続けて直しても 1 通。卓やメモを変えても・元に戻しても届かない', async () => {
    const { id } = await book();
    for (const partySize of [3, 4]) {
      await submit({ type: 'reservation.update', id, changes: { partySize } });
    }
    await settle();
    expect(mails()).toHaveLength(1);
    expect(mails()[0].body).toContain('4名様');

    await submit({
      type: 'reservation.update',
      id,
      changes: { staffNote: '窓側', guestRequest: '静かな席' },
    });
    await submit({
      type: 'seating.assign',
      reservationId: id,
      tableIds: [store.tableIds[1]],
    });
    await submit({ type: 'reservation.update', id, changes: { partySize: 2 } });
    await submit({ type: 'reservation.update', id, changes: { partySize: 4 } });
    await settle();
    expect(mails()).toHaveLength(1);
  });

  it('押し間違えてすぐ取り消した予約・仮押さえ・サイトの予約では送らない', async () => {
    const { id } = await book();
    await submit({ type: 'reservation.action', id, action: 'cancel' });
    await book({ startMs: store.at(20), hold: true });
    await api.get(LedgerWriter).write({
      storeId: store.storeId,
      mutationId: randomUUID(),
      serviceDate: DATE,
      command: store.newReservation({
        source: 'site_controller',
        externalId: 'x-1',
        details: guest,
      }),
      channel: 'media',
      actor: { kind: 'media', connectionId: randomUUID(), name: 'サイト' },
    });
    await settle();
    expect(await history()).toEqual([]);
  });

  it('客の言語で届き、店が直した文を使う。過去に登録された、ほかの経路の文は使わない', async () => {
    const text = { body: 'Text {日時}! {確認ページ}' };
    const old = { kind: 'confirmed', channel: 'sms', language: 'en' };
    await api.db.message_templates.create({
      data: { store_id: store.storeId, ...old, ...text },
    });
    const refused = await store.manager.call(
      'put',
      store.path('/messages/templates/confirmed/sms/en'),
      text,
    );
    expect(refused.status).toBe(400);
    const saved = await store.manager.call<MessageSettings>(
      'put',
      store.path('/messages/templates/confirmed/email/en'),
      { subject: 'See you soon', body: 'See you {日時}! {確認ページ}' },
    );
    expect(saved.data.templates).toMatchObject([
      { kind: 'confirmed', channel: 'email', language: 'en' },
    ]);
    await book({
      details: {
        guestName: 'Sam',
        guestEmail: 'sam@example.com',
        guestPhoneE164: '+819011112222',
        guestLanguage: 'en-US',
      },
    });
    await settle();
    expect(mails()).toMatchObject([
      { channel: 'email', to: 'sam@example.com', subject: 'See you soon' },
    ]);
    expect(mails()[0].body).toMatch(
      /^See you \w{3}, \w{3} \d+, 18:00! https?:/,
    );
  });

  it('届かないときは送り直し、だめなら受信箱で «電話してください» と知らせる', async () => {
    const send = jest
      .spyOn(box, 'send')
      .mockRejectedValueOnce(new Error('timeout'));
    const { id } = await book();
    await settle();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0].id).toBe(send.mock.calls[1][0].id);
    expect(await history()).toMatchObject([{ status: 'sent' }]);

    await submit({
      type: 'reservation.update',
      id,
      changes: { guestEmail: 'gone@bounce.example.com' },
    });
    await submit({ type: 'reservation.action', id, action: 'cancel' });
    await settle();
    expect((await history())[0]).toMatchObject({
      kind: 'cancelled',
      status: 'failed',
      error: 'address_unknown',
    });
    const inbox = Object.values((await store.readLedger()).inbox);
    expect(inbox).toContainEqual(
      expect.objectContaining({
        kind: 'delivery_failed',
        reservationId: id,
        payload: expect.objectContaining({ reason: 'address_unknown' }),
      }),
    );
  });

  it('来店の前の通知の未達は、来店を登録すると要対応から外れ、来店の後は追加しない', async () => {
    const notices = async (id: string) =>
      Object.values((await store.readLedger()).inbox).filter(
        (item) => item.kind === 'delivery_failed' && item.reservationId === id,
      );
    // 来店を登録できるのは当日の予約だけ。通知を送信するのは、来店の時刻より前の予約だけ。
    // 試験を行う時刻が営業時間の外でも登録できるように、理由を添える
    const override = '試験を行う時刻の来店';
    const startMs = Math.ceil(Date.now() / SLOT_MS + 0.1) * SLOT_MS;
    const today = toServiceTime(
      new Date(startMs),
      'Asia/Tokyo',
      29,
    ).serviceDate;
    const seat = (id: string) =>
      submit({ type: 'reservation.action', id, action: 'seat' }, today);
    const change = (id: string) =>
      submit(
        {
          type: 'reservation.update',
          id,
          changes: { partySize: 3 },
          override,
        },
        today,
      );
    const send = jest.spyOn(box, 'send');

    const { id } = await book({ startMs, override }, today);
    await settle();
    send.mockRejectedValueOnce(new MessageRefused('address_unknown'));
    await change(id);
    await settle();
    expect(await notices(id)).toMatchObject([{ status: 'open' }]);
    await seat(id);
    expect(await notices(id)).toMatchObject([{ status: 'done' }]);

    // 送信の結果を待つ間に、お客様が来店した
    const arrived = await book({ startMs, override }, today);
    await settle();
    send.mockImplementationOnce(async () => {
      await seat(arrived.id);
      throw new MessageRefused('address_unknown');
    });
    await change(arrived.id);
    await settle();
    expect((await history())[0]).toMatchObject({
      kind: 'changed',
      status: 'failed',
    });
    expect(await notices(arrived.id)).toEqual([]);
  });

  it('空いた席を知らせる。メールアドレスの登録が無い客は受信箱へ', async () => {
    const [withEmail, byPhone] = [randomUUID(), randomUUID()];
    for (const [id, guestEmail] of [
      [withEmail, 'waiting@example.com'],
      [byPhone, undefined],
    ] as const) {
      await submit({
        type: 'waitlist.add',
        entry: {
          id,
          kind: 'cancellation',
          partySize: 2,
          guestName: '待つ人',
          guestPhoneE164: '+819011113333',
          guestEmail,
          desiredFromMs: store.at(18),
          desiredToMs: store.at(20),
        },
      });
      await submit({ type: 'waitlist.notify', id });
    }
    await settle();
    expect(mails()).toHaveLength(1);
    expect(mails()[0].body).toContain(`/m/${guestLinkCode('w', withEmail)}`);
    // 連絡先を閲覧する権限が無い担当者には、アドレスの代わりに登録の有無を返す
    const seen = await store.viewer.call<{ state: LedgerState }>(
      'get',
      store.path(`/snapshot?date=${DATE}`),
    );
    expect(seen.data.state.waitlist).toMatchObject({
      [withEmail]: { guestEmail: null, hasEmail: true },
      [byPhone]: { guestEmail: null, hasEmail: false },
    });
    const ledger = await store.readLedger();
    expect(ledger.waitlist[withEmail]).not.toHaveProperty('hasEmail');
    const inbox = Object.values(ledger.inbox);
    expect(inbox).toContainEqual(
      expect.objectContaining({
        kind: 'delivery_failed',
        payload: expect.objectContaining({
          reason: 'no_contact',
          waitlistIds: [byPhone],
        }),
      }),
    );
  });
});

describe('支払いのお願いとキャンセル料', () => {
  const pay = async (
    reservationId: string,
    status: string,
    capturedMinor = 0,
  ) => {
    const { id } = await api.db.payments.create({
      data: {
        store_id: store.storeId,
        purpose: 'cancellation_fee',
        ref_id: reservationId,
        provider: 'mock',
        status,
        amount_minor: 3000,
        captured_minor: capturedMinor,
        currency: 'JPY',
        idempotency_key: randomUUID(),
      },
    });
    return id;
  };
  const target = (reservationId: string) => ({
    storeId: store.storeId,
    reservationId,
  });

  /** 決済の側と同じ順序。状態を書くトランザクションで積み、確定してから送り始める */
  const announce = async (
    work: (tx: Tx, notices: PaymentNotices) => Promise<Announce>,
  ) => {
    const notices = api.get(PaymentNotices);
    const start = await api
      .get(BusinessTransaction)
      .run((tx) => work(tx, notices));
    start();
  };

  it('支払いのリンクは 1 回だけ届き、記録に鍵を残さない', async () => {
    const { id } = await book();
    await settle();
    const paymentId = await pay(id, 'requires_action');
    const ask = () =>
      announce((tx, notices) => notices.askToPay(tx, target(id), paymentId));
    await ask();
    await settle();
    await ask();
    await settle();
    expect(mails()).toHaveLength(2);
    const token = guestLinkCode('p', paymentId);
    const asked = mails().find(({ body }) => body.includes(`/pay/${token}`));
    expect(asked?.subject).toContain('お支払いのお手続き');
    expect(await kinds()).toEqual(['confirmed', 'payment_request']);
    expect(JSON.stringify(await history())).not.toContain(token);
  });

  it('送る前に手続きが済んだら送らない。受け取った額は通貨つきで知らせる', async () => {
    const { id } = await book();
    await settle();
    const paid = await pay(id, 'succeeded', 1500);
    await announce((tx, notices) => notices.askToPay(tx, target(id), paid));
    await announce((tx, notices) =>
      notices.feeCharged(tx, { ...target(id), id: paid } as PaymentRecord),
    );
    await settle();
    const items = await history();
    expect(items.find(({ kind }) => kind === 'payment_request')).toMatchObject({
      status: 'skipped',
      error: 'too_late',
    });
    expect(mails().some(({ body }) => body.includes('1,500円'))).toBe(true);
    expect(mails()).toHaveLength(2);
  });

  it('連絡先が無ければ、店の人に電話を頼む。案件の登録に失敗した場合も、やり直して登録する', async () => {
    const { id } = await book({ details: { guestName: '名前だけ' } });
    const paymentId = await pay(id, 'requires_action');
    await settle();
    jest
      .spyOn(api.get(GuestCallRequests), 'add')
      .mockRejectedValueOnce(new Error('接続が切れた'));
    await announce((tx, notices) =>
      notices.askForCard(tx, target(id), paymentId),
    );
    // 失敗だけの回では処理が止まる（送った件数が 0）ため、もう一度進める
    await settle();
    await settle();
    const items = await api.db.inbox_items.findMany({
      where: { store_id: store.storeId, kind: 'delivery_failed' },
    });
    expect(items.map(({ payload }) => payload)).toMatchObject([
      { messageKind: 'payment_request', reason: 'no_contact' },
    ]);
  });

  it('連絡先が無くても、知らせる前に免除した支払いでは、電話を頼まない', async () => {
    const { id } = await book({ details: { guestName: '名前だけ' } });
    const paymentId = await pay(id, 'cancelled');
    await announce((tx, notices) =>
      notices.askToPay(tx, target(id), paymentId),
    );
    await settle();
    expect(await kinds()).toContain('payment_request');
    expect(
      await api.db.inbox_items.count({
        where: { store_id: store.storeId, kind: 'delivery_failed' },
      }),
    ).toBe(0);
  });
});

describe('前日の確認', () => {
  const SOON = addDays(DATE, -5);
  const at = (hour: number) => store.at(hour, 0, SOON);
  const sweep = () => api.get(RemindersService).sweep();
  /** 設定の時間を «いまから予約まで» より長くして、送る時刻が来たことにする */
  const makeDue = async (id: string) => {
    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { remind_hours_before: 72 },
    });
    await api.db
      .$executeRaw`UPDATE booking.reservations SET confirmed_at = now() - interval '30 days' WHERE id = ${id}::uuid`;
  };

  it('何度見回っても 1 通。日時が変わったら、新しい日時でもう 1 通', async () => {
    const { id } = await book({ startMs: at(18) }, SOON);
    await settle();
    await sweep();
    expect(await kinds()).toEqual(['confirmed']);
    await makeDue(id);
    await Promise.all([sweep(), sweep()]);
    await settle();
    await sweep();
    expect(await kinds()).toEqual(['confirmed', 'reminder']);
    await submit(
      { type: 'reservation.update', id, changes: { startMs: at(20) } },
      SOON,
    );
    await settle();
    await sweep();
    await settle();
    expect(await kinds()).toEqual([
      'confirmed',
      'reminder',
      'changed',
      'reminder',
    ]);
  });

  it('止めた店・取り消した予約・取ったばかりの予約には送らない', async () => {
    const [cancelled, fresh] = [
      await book({ startMs: at(18) }, SOON),
      await book({ startMs: at(20) }, SOON),
    ];
    await settle();
    await submit(
      { type: 'reservation.action', id: cancelled.id, action: 'cancel' },
      SOON,
    );
    await settle();
    await makeDue(cancelled.id);
    await sweep();
    expect(await kinds()).not.toContain('reminder');
    await makeDue(fresh.id);
    await store.manager.call('patch', store.path('/messages/settings'), {
      remindEnabled: false,
    });
    await sweep();
    expect(await kinds()).not.toContain('reminder');
    await store.manager.call('patch', store.path('/messages/settings'), {
      remindEnabled: true,
    });
    await sweep();
    expect(await kinds()).toContain('reminder');
  });
});

describe('文の編集と、送った記録', () => {
  const put = (path: string, body: object, call = store.manager.call) =>
    call<MessageSettings>(
      'put',
      store.path(`/messages/templates/${path}`),
      body,
    );

  it('確認ページの抜けた文は保存できない。既定と同じ文は «直していない» に戻る', async () => {
    const bad = await put('confirmed/email/ja', {
      subject: '予約',
      body: '{お名前}様 {なまえ}',
    });
    expect([bad.status, bad.code]).toEqual([422, 'MESSAGE_TEXT_INVALID']);
    expect(bad.body.details ?? bad.body.error?.details).toMatchObject({
      problems: [
        { code: 'unknown', name: 'なまえ' },
        { code: 'missing', placeholder: 'url' },
      ],
    });
    const standard = defaultText('confirmed', 'ja');
    const changed = await put('confirmed/email/ja', {
      ...standard,
      subject: 'お待ちしています',
    });
    expect(changed.data.templates).toHaveLength(1);
    const reset = await put('confirmed/email/ja', standard);
    expect(reset.data.templates).toEqual([]);
    expect((await put('unknown/email/ja', standard)).status).toBe(400);
  });

  it('文を直せるのは店長から。自分のメールへ見本を送れる', async () => {
    const standard = defaultText('reminder', 'ja');
    const refused = await put('reminder/email/ja', standard, store.staff.call);
    expect(refused.status).toBe(403);
    const test = await store.manager.call(
      'post',
      store.path('/messages/test'),
      {
        kind: 'reminder',
        language: 'ja',
        ...standard,
      },
    );
    expect(test.data).toEqual({ to: store.manager.email, isPractice: true });
    expect(mails()).toMatchObject([{ to: store.manager.email }]);
    expect(await history()).toEqual([]);
  });

  it('送り直しは二度押しで 1 通。閲覧だけの人には本文を見せない', async () => {
    const { id } = await book();
    await settle();
    const requestId = randomUUID();
    const send = (body: object, call = store.staff.call) =>
      call<MessageList>('post', store.path('/messages/send'), body);
    const replies = await Promise.all([
      send({ reservationId: id, requestId }),
      send({ reservationId: id, requestId }),
    ]);
    expect(replies.map(({ status }) => status)).toEqual([200, 200]);
    await settle();
    expect(await kinds()).toEqual(['confirmed', 'confirmed']);
    const [seen] = await history(`?reservationId=${id}`, store.viewer.call);
    expect(seen).toMatchObject({ body: null, reservation: { id } });
    expect(
      (await send({ reservationId: id, requestId }, store.viewer.call)).status,
    ).toBe(403);
    const other = await createTestStore(api);
    const stolen = await other.staff.call(
      'post',
      other.path('/messages/send'),
      {
        reservationId: id,
        requestId: randomUUID(),
      },
    );
    expect(stolen.code).toBe('RESERVATION_NOT_FOUND');
  });

  it('連絡先の無い予約は送れないと答える', async () => {
    const { id } = await book({ details: { guestName: '名前だけ' } });
    const reply = await store.staff.call('post', store.path('/messages/send'), {
      reservationId: id,
      requestId: randomUUID(),
    });
    expect([reply.status, reply.code]).toEqual([422, 'MESSAGE_NO_CONTACT']);
  });

  it('«送ったつもり» の箱は、店のオーナーにも開けない', async () => {
    const path = `/v1/business/practice/messages?storeId=${store.storeId}`;
    expect((await store.owner.call('get', path)).status).toBe(404);
    await book();
    await settle();
    await api.db.operators.create({
      data: { user_id: store.viewer.userId, role: 'support' },
    });
    await passSecondFactor(api, store.viewer);
    const opened = await store.viewer.call('get', path);
    expect(opened.data).toMatchObject([{ to: guest.guestEmail }]);
  });
});
