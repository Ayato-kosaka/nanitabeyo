import { randomUUID } from 'node:crypto';
import type { ReservationDetail } from '@shared/contracts/booking';
import type {
  GuestCreateResult,
  GuestReservation,
  GuestWait,
} from '@shared/contracts/guestBooking';
import type { MessageList } from '@shared/contracts/messaging';
import { addDays } from '@shared/domain/serviceDate';
import type { QueryNotificationsResponse } from '@shared/v1/res';
import { OutboxDispatcher } from '../../src/core/ledger';
import { GuestCallRequests } from '../../src/v1/business/messaging/guest-call-requests';
import { MessageComposer } from '../../src/v1/business/messaging/message-composer';
import { MessageSender } from '../../src/v1/business/messaging/message-sender';
import { RemindersService } from '../../src/v1/business/messaging/reminders.service';
import { GuestNoticesService } from '../../src/v1/guest-notices/guest-notices.service';
import { NotificationsService } from '../../src/v1/notifications/notifications.service';
import { startTestApi, type Caller, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  createTestRestaurant,
  createTestStore,
  DATE,
  type TestStore,
} from './support/store';

let api: TestApi;
let store: TestStore;
let restaurantId: string;
let push: jest.SpyInstance;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
beforeEach(async () => {
  store = await createTestStore(api);
  restaurantId = await createTestRestaurant(api, 'テスト食堂');
  await api.db.stores.update({
    where: { id: store.storeId },
    data: {
      restaurant_id: restaurantId,
      verification_status: 'verified',
      verified_at: new Date(),
    },
  });
  // 外の配信へは出さない
  push = jest
    .spyOn(NotificationsService.prototype, 'sendPushNotification')
    .mockResolvedValue();
});
afterEach(() => jest.restoreAllMocks());

let visitor = 0;
/** 一般向けアプリの利用者。匿名の人には users の行が無い */
async function appGuest(
  options: { locale?: string; isAnonymous?: boolean } = {},
) {
  const { locale = 'ja-JP', isAnonymous = false } = options;
  const user = createTestUser({ isAnonymous });
  if (!isAnonymous) {
    await api.db.users.create({
      data: {
        id: user.userId,
        username: `u_${user.userId.slice(0, 8)}`,
        preferred_locale: locale,
      },
    });
  }
  visitor += 1;
  return {
    ...user,
    call: api.caller({
      authorization: `Bearer ${user.token}`,
      'x-forwarded-for': `198.18.0.${visitor}`,
    }),
  };
}
let phone = 0;
const contact = () => ({
  name: '見本 花子',
  phoneE164: `+8180${String(++phone).padStart(8, '0')}`,
});
const book = async (call: Caller, extra: object = {}) => {
  const reply = await call<GuestCreateResult>(
    'post',
    `/v1/restaurants/${restaurantId}/booking/reservations`,
    {
      id: randomUUID(),
      startMs: store.at(18),
      partySize: 2,
      ...contact(),
      ...extra,
    },
  );
  if (reply.status !== 201) throw new Error(JSON.stringify(reply.body));
  return reply.data;
};
const staffDo = async (command: Parameters<TestStore['mutation']>[0]) => {
  const reply = await store.staff.call(
    'post',
    store.path('/mutations'),
    store.mutation(command),
  );
  expect(reply.data.results[0]).toMatchObject({ code: 'ok' });
};
/** 店の人の操作は 1 分待って送るので、待ち時間を飛ばす */
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await api.db
      .$executeRaw`UPDATE booking.outbox SET next_attempt_at = now() WHERE status = 'pending'`;
    if ((await api.get(OutboxDispatcher).drain()) === 0) break;
  }
  expect(
    await api.db.outbox.findMany({
      where: { topic: 'guest.notice', last_error: { not: null } },
      select: { payload: true, last_error: true },
    }),
  ).toEqual([]);
};
const noticesOf = async (call: Caller) =>
  (await call('get', '/v1/notifications')).body
    .data as QueryNotificationsResponse;
const kindsOf = async (call: Caller) =>
  (await noticesOf(call)).data.map(
    ({ notification }) => notification.action_type,
  );

describe('予約の通知', () => {
  it('お店が変更すると、店名・変更後の日時・人数を 1 回だけ通知する', async () => {
    const guest = await appGuest();
    const { id } = await book(guest.call);
    await settle();
    // 本人の予約は、画面で見ているので通知しない
    expect(push).not.toHaveBeenCalled();

    await staffDo({
      type: 'reservation.update',
      id,
      changes: { startMs: store.at(19), partySize: 3 },
    });
    await settle();
    expect(push).toHaveBeenCalledTimes(1);
    const [recipient, message] = push.mock.calls[0];
    expect(recipient).toBe(guest.userId);
    expect(message).toMatchObject({
      title: 'テスト食堂',
      body: expect.stringMatching(/19:00 3名です。$/),
      data: {
        type: 'booking',
        kind: 'changed',
        reservationId: id,
        restaurantId,
      },
      expiration: store.at(19) / 1000,
    });
    // 端末のロック画面と配信の会社に、客の情報を出さない
    expect(JSON.stringify(message)).not.toMatch(/花子|\+81/);

    // 本人の予約の確定も、一覧には残る
    const { data: items } = await noticesOf(guest.call);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      notification: { target_table: 'booking_reservations', target_id: id },
      actors: [],
      booking: {
        storeName: 'テスト食堂',
        restaurantId,
        startMs: store.at(19),
        partySize: 3,
        timeZone: 'Asia/Tokyo',
      },
    });

    // 同じ送信がもう一度届いても、行も通知も増えない
    await api.db.$executeRaw`
      UPDATE booking.outbox SET status = 'pending', next_attempt_at = now() WHERE topic = 'guest.notice'`;
    await settle();
    expect(push).toHaveBeenCalledTimes(1);
    expect(await kindsOf(guest.call)).toEqual(['changed', 'confirmed']);
  });

  it('#2267 本人の確定・変更・キャンセルは、端末へ通知せず、一覧に残す。お店のキャンセルは通知する', async () => {
    const guest = await appGuest();
    const mine = await book(guest.call);
    await settle();
    await guest.call('patch', `/v1/booking/${mine.token}`, {
      startMs: store.at(19),
    });
    await settle();
    await guest.call('post', `/v1/booking/${mine.token}/cancel`, {
      reason: null,
      shownFeeMinor: 0,
    });
    await settle();
    expect(push).not.toHaveBeenCalled();
    const own = ['cancelled', 'changed', 'confirmed'];
    expect(await kindsOf(guest.call)).toEqual(own);
    const { id } = await book(guest.call);
    await settle();
    await staffDo({ type: 'reservation.action', id, action: 'cancel' });
    await settle();
    expect(push).toHaveBeenCalledTimes(1);
    expect(await kindsOf(guest.call)).toEqual([
      'cancelled',
      'confirmed',
      ...own,
    ]);
  });

  it('返事を待つ店: お店が確定したとき・断ったときに通知する', async () => {
    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { web_confirm_mode: 'request' },
    });
    const guest = await appGuest({ locale: 'en-US' });
    const ok = await book(guest.call);
    const ng = await book(guest.call, { startMs: store.at(20) });
    await settle();
    expect(push).not.toHaveBeenCalled();
    await staffDo({ type: 'reservation.action', id: ok.id, action: 'confirm' });
    await settle();
    await staffDo({ type: 'reservation.action', id: ng.id, action: 'decline' });
    await settle();
    expect(push.mock.calls.map(([, message]) => message.body)).toEqual([
      expect.stringMatching(
        /^Your booking for .* 18:00, 2 people, is confirmed\.$/,
      ),
      expect.stringMatching(/couldn't take your booking/),
    ]);
  });

  it('前日の確認に «来店する» と答えると、お店の台帳に記録される', async () => {
    const guest = await appGuest();
    // 送る対象は来店の 168 時間前（設定の上限）まで。DATE（世界時で 7 日後）の 18 時は、
    // 日本時間の 9〜18 時に実行すると 168 時間より先になるので、その前の日を予約する
    const { id, token } = await book(guest.call, {
      startMs: store.at(18, 0, addDays(DATE, -1)),
    });
    await settle();
    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { remind_enabled: true, remind_hours_before: 168 },
    });
    // 送る時刻より前に確定していた予約だけが対象になる
    await api.db.reservations.update({
      where: { id },
      data: { confirmed_at: new Date(0) },
    });
    await api.get(RemindersService).sweep();
    await settle();
    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0][1]).toMatchObject({
      categoryId: 'booking_reminder',
      data: { kind: 'reminder', reservationId: id },
    });
    const { data } = await guest.call<GuestReservation>(
      'post',
      `/v1/booking/${token}/reconfirm`,
    );
    expect(data.isGuestConfirmed).toBe(true);
    await settle();
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('受け取らない設定の人には、一覧にだけ残す', async () => {
    const guest = await appGuest();
    await guest.call(
      'patch',
      '/v1/users/me/notification-preferences/bookings',
      {
        enabled: false,
      },
    );
    const { id } = await book(guest.call);
    await settle();
    await staffDo({ type: 'reservation.action', id, action: 'cancel' });
    await settle();
    expect(push).not.toHaveBeenCalled();
    expect(await kindsOf(guest.call)).toEqual(['cancelled', 'confirmed']);
  });

  it('匿名の人の予約・店が入れた予約では、何も積まない・送らない', async () => {
    const guest = await appGuest({ isAnonymous: true });
    const { id } = await book(guest.call, { email: 'hanako@example.com' });
    await staffDo({ type: 'reservation.action', id, action: 'cancel' });
    const byStaff = store.newReservation({
      details: { guestName: '電話の客', guestPhoneE164: '+819000000000' },
    });
    await staffDo(byStaff);
    await settle();
    expect(push).not.toHaveBeenCalled();
    expect(
      await api.db.notifications.count({
        where: { target_id: { in: [id, byStaff.id] } },
      }),
    ).toBe(0);
  });

  it('空席待ち: 席が空くと、返事の期限を添えて通知する', async () => {
    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { waitlist_enabled: true },
    });
    const guest = await appGuest();
    const id = randomUUID();
    const joined = await guest.call<GuestWait>(
      'post',
      `/v1/restaurants/${restaurantId}/booking/waitlist`,
      {
        id,
        date: DATE,
        fromMinute: 1080,
        toMinute: 1200,
        partySize: 2,
        ...contact(),
      },
    );
    expect(joined.status).toBe(201);
    await staffDo({ type: 'waitlist.notify', id });
    await settle();
    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0][1]).toMatchObject({
      body: expect.stringMatching(
        /2名のお席が空きました。.+までにお返事ください。$/,
      ),
      data: { kind: 'waitlist_open', reservationId: null },
    });
    const { data: items } = await noticesOf(guest.call);
    expect(items[0].booking).toMatchObject({
      storeName: 'テスト食堂',
      partySize: 2,
    });
  });
});

describe('#2267 電話で連絡する予約', () => {
  /** 受付管理に登録された、電話での連絡が必要な通知の種類 */
  const callsOf = async (reservationId: string) =>
    (
      await api.db.inbox_items.findMany({
        where: { reservation_id: reservationId, kind: 'delivery_failed' },
        orderBy: { created_at: 'asc' },
        select: { payload: true },
      })
    ).map(({ payload }) => {
      const { messageKind, reason } = payload as Record<string, string>;
      return `${messageKind}:${reason}`;
    });
  const listOf = async (query: string) =>
    (
      await store.manager.call<MessageList>(
        'get',
        store.path(`/messages${query}`),
      )
    ).data;
  const messagesOf = async (reservationId: string) =>
    (await listOf(`?reservationId=${reservationId}`)).items.map(
      ({ kind, status, error, isToldInApp }) => ({
        kind,
        status,
        error,
        isToldInApp,
      }),
    );
  /** メールアドレスが必須になる前に登録された予約 */
  const withoutEmail = async (call: Caller, extra: object = {}) => {
    const made = await book(call, { email: 'hanako@example.com', ...extra });
    await api.db.reservations.update({
      where: { id: made.id },
      data: { guest_email: null },
    });
    return made;
  };
  const askFirst = () =>
    api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { web_confirm_mode: 'request' },
    });

  it('店舗ページの予約: メールが無いお客様への承認・変更・取消・お断りを、受付管理に登録する', async () => {
    await askFirst();
    const { call } = await appGuest({ isAnonymous: true });
    const { id } = await withoutEmail(call);
    const declined = await withoutEmail(call, { startMs: store.at(20) });
    await settle();
    // 受け付けただけの間は、伝える結果がまだ無い
    expect(await callsOf(id)).toEqual([]);
    await staffDo({ type: 'reservation.action', id, action: 'confirm' });
    await settle();
    await staffDo({
      type: 'reservation.update',
      id,
      changes: { startMs: store.at(19) },
    });
    await settle();
    await staffDo({ type: 'reservation.action', id, action: 'cancel' });
    await settle();
    expect(await callsOf(id)).toEqual([
      'confirmed:no_contact',
      'changed:no_contact',
      'cancelled:no_contact',
    ]);
    await staffDo({
      type: 'reservation.action',
      id: declined.id,
      action: 'decline',
    });
    await settle();
    expect(await callsOf(declined.id)).toEqual(['request_declined:no_contact']);
  });

  it('本人が画面で行った確定・変更・取消と、電話・店頭で受けた予約の変更・取消は、登録しない', async () => {
    const { call } = await appGuest({ isAnonymous: true });
    const mine = await withoutEmail(call);
    await settle();
    await call('patch', `/v1/booking/${mine.token}`, { startMs: store.at(19) });
    await settle();
    await call('post', `/v1/booking/${mine.token}/cancel`, {
      reason: null,
      shownFeeMinor: 0,
    });
    await settle();
    expect(await callsOf(mine.id)).toEqual([]);
    for (const source of ['phone', 'staff'] as const) {
      const command = store.newReservation({
        source,
        details: { guestName: '見本 次郎', guestPhoneE164: '+819011112222' },
      });
      await staffDo(command);
      await settle();
      const { id } = command;
      await staffDo({
        type: 'reservation.update',
        id,
        changes: { startMs: store.at(19) },
      });
      await settle();
      await staffDo({ type: 'reservation.action', id, action: 'cancel' });
      await settle();
      expect((await messagesOf(id)).map(({ kind }) => kind)).toEqual([
        'cancelled',
        'changed',
        'confirmed',
      ]);
      expect(await callsOf(id)).toEqual([]);
    }
  });

  it('アプリの予約: アプリ内で知らせるため登録せず、店舗の履歴に «アプリ内で通知済み» と返す', async () => {
    const guest = await appGuest();
    const { id } = await book(guest.call);
    await settle();
    await staffDo({
      type: 'reservation.update',
      id,
      changes: { startMs: store.at(19) },
    });
    await settle();
    await staffDo({ type: 'reservation.action', id, action: 'cancel' });
    await settle();
    expect(await callsOf(id)).toEqual([]);
    const told = { status: 'skipped', error: 'no_contact', isToldInApp: true };
    expect(await messagesOf(id)).toEqual([
      { kind: 'cancelled', ...told },
      { kind: 'changed', ...told },
      { kind: 'confirmed', ...told },
    ]);
    const detail = await store.manager.call<ReservationDetail>(
      'get',
      store.path(`/reservations/${id}`),
    );
    expect(detail.data.messages[0]).toMatchObject({ isToldInApp: true });
    expect(await listOf(`?reservationId=${id}`)).toMatchObject({
      isAppGuest: true,
    });
    // 匿名の利用者には、アプリ内通知が届かない
    const anonymous = await appGuest({ isAnonymous: true });
    const other = await book(anonymous.call, {
      email: 'hanako@example.com',
      startMs: store.at(20),
    });
    await settle();
    expect(await messagesOf(other.id)).toEqual([
      { kind: 'confirmed', status: 'sent', error: null, isToldInApp: false },
    ]);
    expect(await listOf(`?reservationId=${other.id}`)).toMatchObject({
      isAppGuest: false,
    });
    expect(await listOf('')).not.toHaveProperty('isAppGuest');
  });

  it('送信の記録の «未達» には、アプリ内で知らせた通知を含めない。続きを読んでも、抜けと重なりが無い', async () => {
    const member = await appGuest();
    const told = await book(member.call);
    const { call } = await appGuest({ isAnonymous: true });
    const ids: string[] = [];
    for (const hour of [19, 20]) {
      ids.push((await withoutEmail(call, { startMs: store.at(hour) })).id);
    }
    await settle();
    for (const id of [ids[0], told.id, ids[1]]) {
      await staffDo({ type: 'reservation.action', id, action: 'cancel' });
      await settle();
    }
    const seen: string[] = [];
    for (let cursor = ''; ; ) {
      const page = await listOf(
        `?status=bounced,failed,skipped&limit=1${cursor && `&cursor=${cursor}`}`,
      );
      seen.push(
        ...page.items.map((row) => `${row.kind}:${row.reservation?.id}`),
      );
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(seen.filter((one) => one.startsWith('cancelled'))).toEqual([
      `cancelled:${ids[1]}`,
      `cancelled:${ids[0]}`,
    ]);
    expect(seen).toHaveLength(new Set(seen).size);
    expect(seen.some((one) => one.endsWith(told.id))).toBe(false);
    // 絞り込まない一覧と、その予約の一覧には残る
    expect(
      (await listOf('')).items.map((row) => row.reservation?.id),
    ).toContain(told.id);
  });

  it('案件の登録に失敗した場合は、通知の記録ごとやり直し、案件を登録する', async () => {
    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { waitlist_enabled: true },
    });
    const { call } = await appGuest({ isAnonymous: true });
    const { id } = await withoutEmail(call);
    await settle();
    const add = jest.spyOn(api.get(GuestCallRequests), 'add');
    const failOnce = () => add.mockRejectedValueOnce(new Error('接続が切れた'));

    failOnce();
    await staffDo({ type: 'reservation.action', id, action: 'cancel' });
    await settle();
    expect(add).toHaveBeenCalledTimes(2);
    expect(await callsOf(id)).toEqual(['cancelled:no_contact']);
    expect((await messagesOf(id)).map(({ kind }) => kind)).toEqual([
      'cancelled',
      'confirmed',
    ]);

    const waitingId = randomUUID();
    const joined = await call<GuestWait>(
      'post',
      `/v1/restaurants/${restaurantId}/booking/waitlist`,
      {
        id: waitingId,
        date: DATE,
        fromMinute: 1080,
        toMinute: 1200,
        partySize: 2,
        ...contact(),
        email: 'hanako@example.com',
      },
    );
    expect(joined.status).toBe(201);
    await api.db.waitlist.update({
      where: { id: waitingId },
      data: { guest_email: null },
    });
    failOnce();
    await staffDo({ type: 'waitlist.notify', id: waitingId });
    // 失敗だけの回では処理が止まる（送った件数が 0）ため、もう一度進める
    await settle();
    await settle();
    expect(
      await api.db.inbox_items.findMany({
        where: {
          store_id: store.storeId,
          payload: { path: ['messageKind'], equals: 'waitlist_open' },
        },
        select: { payload: true },
      }),
    ).toMatchObject([{ payload: { waitlistIds: [waitingId] } }]);
  });

  describe('空席の案内を承諾した予約', () => {
    /** 空席待ちに登録したお客様へ、店舗が席を案内する。承諾するのは acceptBy */
    const acceptOffer = async (
      joinBy: Caller,
      acceptBy: Caller,
      { isEmailRemoved = false } = {},
    ) => {
      await api.db.store_settings.update({
        where: { store_id: store.storeId },
        data: { waitlist_enabled: true },
      });
      const id = randomUUID();
      const joined = await joinBy<GuestWait>(
        'post',
        `/v1/restaurants/${restaurantId}/booking/waitlist`,
        {
          id,
          date: DATE,
          fromMinute: 1080,
          toMinute: 1200,
          partySize: 2,
          ...contact(),
          email: isEmailRemoved ? 'hanako@example.com' : undefined,
        },
      );
      expect(joined.status).toBe(201);
      if (isEmailRemoved) {
        await api.db.waitlist.update({
          where: { id },
          data: { guest_email: null },
        });
      }
      const startMs = store.at(18);
      await staffDo({
        type: 'waitlist.notify',
        id,
        offer: { reservationId: randomUUID(), code: 'ABCDEF', startMs },
      });
      await settle();
      const booked = await acceptBy<GuestCreateResult>(
        'post',
        `/v1/booking/waitlist/${joined.data.token}/accept`,
        { id: randomUUID(), startMs },
      );
      expect(booked.data.status).toBe('confirmed');
      await settle();
      return booked.data.id;
    };
    const changeAndCancel = async (id: string) => {
      await staffDo({
        type: 'reservation.update',
        id,
        changes: { startMs: store.at(19) },
      });
      await settle();
      await staffDo({ type: 'reservation.action', id, action: 'cancel' });
      await settle();
    };

    it('アプリの利用者の予約として一覧に表示し、変更・取消をアプリ内通知で知らせる。電話の案件は登録しない', async () => {
      const guest = await appGuest();
      const visitor = await appGuest({ isAnonymous: true });
      // 案内のメールの URL から、ログインしていない画面で承諾した場合も同じ
      for (const acceptBy of [guest.call, visitor.call]) {
        const id = await acceptOffer(guest.call, acceptBy);
        const mine = await guest.call<{ items: { id: string }[] }>(
          'get',
          '/v1/booking/mine',
        );
        expect(mine.data.items.map((item) => item.id)).toContain(id);
        await changeAndCancel(id);
        expect(await callsOf(id)).toEqual([]);
        expect((await kindsOf(guest.call)).slice(0, 2)).toEqual([
          'cancelled',
          'changed',
        ]);
      }
    });

    it('店舗ページのお客様: 本人が承諾した確定は案件にせず、店舗による変更・取消を登録する', async () => {
      const { call } = await appGuest({ isAnonymous: true });
      const id = await acceptOffer(call, call, { isEmailRemoved: true });
      expect(await callsOf(id)).toEqual([]);
      await changeAndCancel(id);
      expect(await callsOf(id)).toEqual([
        'changed:no_contact',
        'cancelled:no_contact',
      ]);
    });
  });

  it('送信を待つ間にメールアドレスが削除された通知も、登録する', async () => {
    const { call } = await appGuest({ isAnonymous: true });
    const { id } = await book(call, { email: 'hanako@example.com' });
    await settle();
    await staffDo({ type: 'reservation.action', id, action: 'cancel' });
    const send = jest.spyOn(api.get(MessageSender), 'send');
    const render = jest
      .spyOn(api.get(MessageComposer), 'ofReservation')
      .mockImplementationOnce(async (reservationId) => {
        render.mockRestore();
        await api.db.reservations.update({
          where: { id: reservationId },
          data: { guest_email: null },
        });
        return api.get(MessageComposer).ofReservation(reservationId);
      });
    await settle();
    expect(send).not.toHaveBeenCalled();
    expect((await messagesOf(id))[0]).toMatchObject({
      kind: 'cancelled',
      status: 'skipped',
      error: 'no_contact',
    });
    expect(await callsOf(id)).toEqual(['cancelled:no_contact']);
  });

  it('メールが無いアプリの予約でも、アプリ内通知の送信をすぐに始める', async () => {
    const guest = await appGuest();
    const { id } = await book(guest.call);
    await settle();
    await staffDo({ type: 'reservation.action', id, action: 'cancel' });
    const kick = jest.spyOn(api.get(OutboxDispatcher), 'kick');
    await settle();
    expect(kick).toHaveBeenCalled();
  });

  it('空席の案内: アプリの利用者にはアプリ内で知らせ、店舗ページからのお客様は受付管理に登録する', async () => {
    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { waitlist_enabled: true },
    });
    const waitingIds: string[] = [];
    for (const isAnonymous of [false, true]) {
      const { call } = await appGuest({ isAnonymous });
      const id = randomUUID();
      const joined = await call<GuestWait>(
        'post',
        `/v1/restaurants/${restaurantId}/booking/waitlist`,
        {
          id,
          date: DATE,
          fromMinute: 1080,
          toMinute: 1200,
          partySize: 2,
          ...contact(),
          email: isAnonymous ? 'hanako@example.com' : undefined,
        },
      );
      expect(joined.status).toBe(201);
      await api.db.waitlist.update({
        where: { id },
        data: { guest_email: null },
      });
      await staffDo({ type: 'waitlist.notify', id });
      await settle();
      waitingIds.push(id);
    }
    const items = await api.db.inbox_items.findMany({
      where: { store_id: store.storeId, kind: 'delivery_failed' },
      select: { payload: true },
    });
    expect(items).toEqual([
      {
        payload: expect.objectContaining({
          reason: 'no_contact',
          waitlistIds: [waitingIds[1]],
        }),
      },
    ]);
  });
});

describe('来店後のお願い', () => {
  const HOUR = 60 * 60_000;
  /** いまが、指定した時になる時間帯 */
  const zoneAt = (hour: number) => {
    let offset = hour - new Date().getUTCHours();
    if (offset > 12) offset -= 24;
    if (offset < -12) offset += 24;
    // Etc/GMT は符号が逆
    return `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
  };
  const setZone = (timezone: string) =>
    api.db.stores.update({ where: { id: store.storeId }, data: { timezone } });
  /** 3 時間前に退店した予約 */
  const visited = async (call: Caller, hour = 18, status = 'left') => {
    const { id } = await book(call, { startMs: store.at(hour) });
    await api.db.reservations.update({
      where: { id },
      data: {
        status,
        start_at: new Date(Date.now() - 5 * HOUR),
        end_at: new Date(Date.now() - 3 * HOUR),
      },
    });
    return id;
  };
  const sweep = async () => {
    const result = await api.get(GuestNoticesService).sweepVisits();
    await settle();
    return result.queued;
  };

  it('昼の間に、1 件の予約に 1 回だけ送る', async () => {
    const guest = await appGuest();
    const id = await visited(guest.call);
    await settle();
    await setZone(zoneAt(3));
    expect(await sweep()).toBe(0);
    await setZone(zoneAt(12));
    expect(await sweep()).toBe(1);
    expect(await sweep()).toBe(0);
    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0][1]).toMatchObject({
      title: 'テスト食堂',
      data: { kind: 'visit_followup', reservationId: id, restaurantId },
    });
    expect(await kindsOf(guest.call)).toEqual(['visit_followup']);
    // 続けて通っても、30 日は重ねて頼まない
    await setZone('Asia/Tokyo');
    await visited(guest.call, 20);
    await setZone(zoneAt(12));
    expect(await sweep()).toBe(0);
  });

  it('来店の記録が無い予約と、もう投稿した人には送らない', async () => {
    const [absent, posted] = [await appGuest(), await appGuest()];
    await visited(absent.call, 18, 'no_show');
    await visited(posted.call, 20);
    await settle();
    await setZone(zoneAt(12));
    await api.db.dish_categories.upsert({
      where: { id: 'Q-notice' },
      update: {},
      create: {
        id: 'Q-notice',
        label_en: 'sashimi',
        labels: {},
        image_url: '',
        tags: [],
      },
    });
    const { id: dish_id } = await api.db.dishes.create({
      data: { restaurant_id: restaurantId, category_id: 'Q-notice' },
    });
    await api.db.dish_reviews.create({
      data: {
        dish_id,
        comment: 'おいしい',
        original_language_code: 'ja',
        user_id: posted.userId,
        rating: 5,
      },
    });
    expect(await sweep()).toBe(0);
    expect(push).not.toHaveBeenCalled();
  });
});
