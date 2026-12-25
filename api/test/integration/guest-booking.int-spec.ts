import { randomUUID } from 'node:crypto';
import type {
  GuestBookingPage,
  GuestBookingSummary,
  GuestCalendar,
  GuestSlots,
} from '@shared/contracts/guestBooking';
import { addDays } from '@shared/domain/serviceDate';
import { startTestApi, type Caller, type TestApi } from './support/api';
import {
  createTestRestaurant,
  createTestStore,
  DATE,
  type TestStore,
} from './support/store';

let api: TestApi;
let store: TestStore;
let restaurantId: string;
let call: Caller;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());

/** 店の確かめが済んだ、客が予約できる店 */
async function openStore(options?: Parameters<typeof createTestStore>[1]) {
  const created = await createTestStore(api, options);
  const id = await createTestRestaurant(api, 'テスト食堂');
  await api.db.stores.update({
    where: { id: created.storeId },
    data: {
      restaurant_id: id,
      verification_status: 'verified',
      verified_at: new Date(),
    },
  });
  return { created, id };
}
/** 客ごとに別の相手にする（回数の上限を、テストどうしで食い合わないように） */
let visitor = 0;
const newGuest = (headers: Record<string, string> = {}) => {
  visitor += 1;
  return api.caller({
    'x-forwarded-for': `198.51.${100 + (visitor >> 8)}.${visitor & 255}`,
    ...headers,
  });
};
beforeEach(async () => {
  const { created, id } = await openStore();
  store = created;
  restaurantId = id;
  call = newGuest();
});
const at = (suffix = '', key = restaurantId) =>
  `/v1/restaurants/${key}/booking${suffix}`;
const settings = (data: object) =>
  api.db.store_settings.update({ where: { store_id: store.storeId }, data });
const fill = async (hour: number, count: number, date = DATE) => {
  for (let i = 0; i < count; i++) {
    const reply = await store.staff.call(
      'post',
      store.path('/mutations'),
      store.mutation(
        store.newReservation({
          startMs: store.at(hour, 0, date),
          partySize: 4,
          details: { guestName: `客${i}` },
        }),
        { serviceDate: date },
      ),
    );
    expect(reply.data.results[0].code).toBe('ok');
  }
};

describe('店のページが見る «いま予約できるか»', () => {
  it('受けている店: 人数と日付の範囲と、いちばん早い空きが返る', async () => {
    const { status, data } = await call<GuestBookingSummary>(
      'get',
      at(`?partySize=2`),
    );
    expect(status).toBe(200);
    if (data.state === 'off') throw new Error('off');
    expect(data).toMatchObject({
      state: 'open',
      storeId: store.storeId,
      key: restaurantId,
      confirmMode: 'instant',
      minParty: 1,
      maxParty: 8,
      pausedUntilMs: null,
    });
    expect(data.next?.slots.length).toBeGreaterThan(0);
    const some = await call<GuestBookingSummary>(
      'get',
      at(`?partySize=2&date=${DATE}`),
    );
    expect(some.data).toMatchObject({
      next: { date: DATE, partySize: 2 },
    });
    if (some.data.state === 'off') throw new Error('off');
    expect(some.data.next?.slots[0]).toEqual({
      startMs: store.at(17),
      minute: 17 * 60,
      isFew: false,
    });
  });

  it('受けていない店・知らない店・変な鍵は、どれも 200 の off', async () => {
    const off = async (path: string, more = {}) => {
      const reply = await call('get', path);
      expect([reply.status, reply.data]).toEqual([
        200,
        { state: 'off', ...more },
      ]);
    };
    await off(at('', randomUUID()));
    await off(at('', "a'b"));
    await off(at('', 'no-such-store'));
    // 登録のある店舗だけ、当日の営業時間の計算に使う時間帯を返す
    await settings({ web_enabled: false });
    await off(at(), { timeZone: 'Asia/Tokyo' });
    await settings({ web_enabled: true });
    await api.db.stores.update({
      where: { id: store.storeId },
      data: { verification_status: 'pending' },
    });
    await off(at());
    await off(at('', store.storeId));
  });

  it('止めている間は paused。戻す時刻が返り、空きは返さない', async () => {
    const until = new Date(Date.now() + 3600_000);
    await settings({ web_paused_until: until });
    const reply = await call<GuestBookingSummary>('get', at('?partySize=2'));
    expect(reply.data).toMatchObject({
      state: 'paused',
      pausedUntilMs: until.getTime(),
      next: null,
    });
    const slots = await call<GuestSlots>(
      'get',
      at(`/slots?date=${DATE}&partySize=2`),
    );
    expect(slots.data).toMatchObject({ slots: [], dayReason: 'web_closed' });
    await settings({ web_paused_until: null });
    await api.db.stores.update({
      where: { id: store.storeId },
      data: { status: 'paused', paused_until: null },
    });
    const closed = await call<GuestBookingSummary>('get', at());
    expect(closed.data).toMatchObject({ state: 'paused', pausedUntilMs: null });
  });

  it('練習用の店は店の ID で開ける。店舗マスターの店は slug でも開ける', async () => {
    const demo = await createTestStore(api, { isDemo: true });
    const page = await call<GuestBookingPage>('get', at('/page', demo.storeId));
    expect(page.data).toMatchObject({
      isPractice: true,
      storeName: 'テスト食堂',
      key: demo.storeId,
      restaurantId: null,
    });
    const slug = `s-${store.storeId.slice(0, 8)}`;
    await api.db.stores.update({
      where: { id: store.storeId },
      data: { slug },
    });
    const bySlug = await call<GuestBookingPage>(
      'get',
      at('/page', slug.toUpperCase()),
    );
    expect(bySlug.data).toMatchObject({ key: slug, storeId: store.storeId });
    const unknown = await call('get', at('/page', 'no-such-store'));
    expect([unknown.status, unknown.code]).toEqual([404, 'STORE_NOT_FOUND']);
  });
});

describe('予約の画面', () => {
  it('コース・席・質問は、ネットに出すものだけを客の言葉で返す', async () => {
    const { db } = api;
    const owner = { store_id: store.storeId };
    await db.courses.createMany({
      data: [
        {
          ...owner,
          name: '夜のコース',
          price_amount: 5000,
          translations: { en: { name: 'Dinner course' } },
        },
        { ...owner, name: '店だけのコース', is_web_visible: false },
        { ...owner, name: '終わったコース', is_active: false },
      ],
    });
    const hidden = await db.seat_types.create({
      data: { ...owner, name: '控室', is_web_visible: false },
    });
    await db.seat_types.create({ data: { ...owner, name: '卓の無い席' } });
    await db.guest_questions.create({
      data: {
        ...owner,
        label: '駐車場は使いますか',
        kind: 'select',
        options: [{ value: 'y', label: 'はい' }],
        translations: { en: { label: 'Parking?', options: { y: 'Yes' } } },
      },
    });
    const ja = await call<GuestBookingPage>('get', at('/page'));
    expect(ja.data.courses.map((course) => course.name)).toEqual([
      '夜のコース',
    ]);
    expect(ja.data.seatTypes).toEqual([
      { id: store.seatTypeId, name: 'テーブル' },
    ]);
    expect(ja.data.seatTypes.some(({ id }) => id === hidden.id)).toBe(false);
    const en = await newGuest({
      'accept-language': 'en-US,en;q=0.9',
    })<GuestBookingPage>('get', at('/page'));
    expect(en.data.courses[0]).toMatchObject({
      name: 'Dinner course',
      priceAmount: 5000,
    });
    expect(en.data.questions[0]).toMatchObject({
      label: 'Parking?',
      options: [{ value: 'y', label: 'Yes' }],
    });
  });

  it('暦: 空き・残りわずか・満席・休み・受付の外が分かれる', async () => {
    const next = (days: number) => addDays(DATE, days);
    await fill(17, 2, DATE);
    await fill(19, 2, DATE);
    await fill(21, 2, DATE);
    await api.db.calendar_overrides.create({
      data: {
        store_id: store.storeId,
        service_date: new Date(next(1)),
        kind: 'closed',
      },
    });
    const { data } = await call<GuestCalendar>(
      'get',
      at(`/calendar?from=${DATE}&to=${next(55)}&partySize=4`),
    );
    expect(data.days).toHaveLength(56);
    expect(data.days.slice(0, 3)).toEqual([
      { date: DATE, state: 'full' },
      { date: next(1), state: 'closed' },
      { date: next(2), state: 'available' },
    ]);
    expect(data.days.at(-1)).toEqual({ date: next(55), state: 'not_open' });
    const tooLong = await call(
      'get',
      at(`/calendar?from=${DATE}&to=${next(90)}&partySize=2`),
    );
    expect([tooLong.status, tooLong.code]).toEqual([400, 'VALIDATION_ERROR']);
  });

  it('満席の時刻には、近い時刻・近い日・同じ事業者のほかの店・待ちの案が付く', async () => {
    await fill(18, 2);
    const { created: sister, id: sisterKey } = await openStore();
    await api.db.stores.update({
      where: { id: sister.storeId },
      data: { organization_id: store.organizationId },
    });
    const ask = () =>
      call<GuestSlots>(
        'get',
        at(`/slots?date=${DATE}&partySize=4&minute=1080`),
      );
    const alone = await ask();
    expect(alone.data.alternatives?.stores).toEqual([]);
    await api.db.store_groups.create({
      data: {
        organization_id: store.organizationId,
        name: 'なかま',
        shares_availability: true,
        store_group_members: {
          create: [{ store_id: store.storeId }, { store_id: sister.storeId }],
        },
      },
    });
    const { data } = await ask();
    const wanted = data.slots.find((slot) => slot.minute === 1080);
    expect(wanted).toMatchObject({ isAvailable: false, reason: 'full' });
    expect(data.alternatives).toMatchObject({
      times: [{ minute: 1200 }, { minute: 1215 }, { minute: 1230 }],
      seatTypes: [],
      stores: [{ key: sisterKey, name: 'テスト食堂', minute: 1080 }],
      canWait: true,
    });
    expect(data.alternatives?.days).toHaveLength(3);
    // 空いている時刻なら、案は要らない
    const open = await call<GuestSlots>(
      'get',
      at(`/slots?date=${DATE}&partySize=4&minute=1200`),
    );
    expect(open.data.alternatives).toBeNull();
  });

  it('期限の過ぎた仮押さえは、片付ける前でも空いている', async () => {
    await fill(18, 2);
    await api.db.reservations.updateMany({
      where: { store_id: store.storeId },
      data: { status: 'hold', hold_expires_at: new Date(Date.now() - 1000) },
    });
    const { data } = await call<GuestSlots>(
      'get',
      at(`/slots?date=${DATE}&partySize=4&minute=1080`),
    );
    expect(data.alternatives).toBeNull();
  });
});
