import { randomUUID } from 'node:crypto';
import type {
  GetRestaurantOpeningHoursResponse,
  GetRestaurantProfileResponse,
} from '@shared/v1/res';
import type {
  AlertContactResult,
  ReservationImpact,
  ChangeRequest,
  EntryLink,
  FloorInput,
  ReceptionPreview,
  StoreCalendar,
  StoreFloor,
  StoreHours,
  StoreLinks,
  StorePage,
  StoreReception,
} from '@shared/contracts/stores';
import { japaneseHolidayName } from '@shared/domain/holidays';
import { addDays } from '@shared/domain/serviceDate';
import { LedgerClock } from '../../src/core/ledger';
import { DishesRepository } from '../../src/v1/dishes/dishes.repository';
import { RestaurantsRepository } from '../../src/v1/restaurants/restaurants.repository';
import { startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  createTestRestaurant,
  createTestStore,
  DATE,
  passSecondFactor,
  type TestStore,
} from './support/store';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());

/** 本人確認の済んだ店。取り込みの電話とサイトを 1 つずつ持つ */
async function createVerifiedStore() {
  const store = await createTestStore(api);
  const name = `設定の店 ${store.storeId.slice(0, 6)}`;
  const restaurantId = await createTestRestaurant(api, name);
  await api.db.$executeRaw`
    INSERT INTO restaurant_links (restaurant_id, kind, value, source, fetched_at) VALUES
      (${restaurantId}::uuid, 'phone', '+81312340001', 'official_site', now() - interval '30 days'),
      (${restaurantId}::uuid, 'website', 'https://example.com/old', 'overture', now() - interval '30 days')`;
  await api.db.stores.update({
    where: { id: store.storeId },
    data: {
      restaurant_id: restaurantId,
      verification_status: 'verified',
      verified_at: new Date(),
    },
  });
  return { ...store, restaurantId, name };
}
const consumer = () => {
  const visitor = createTestUser({ isAnonymous: true });
  return api.caller({ authorization: `Bearer ${visitor.token}` });
};
const slot = (open: number, close: number) => ({
  openMinute: open * 60,
  closeMinute: close * 60,
});

describe('基本の情報', () => {
  it('保存できない文字（U+0000、途中で切れた絵文字）は 400 とし、保存済みの値を変えない', async () => {
    const store = await createVerifiedStore();
    const { call } = store.manager;
    const readBasic = async () =>
      (await call<StorePage>('get', store.path('/page'))).data.basic;
    const basic = await readBasic();
    for (const text of ['炭火\u0000の店', '炭火の店\ud83d', '\ude00炭火の店']) {
      for (const set of [{ headline: text }, { description: text }]) {
        const reply = await call('put', store.path('/page'), {
          ...basic,
          ...set,
        });
        expect([reply.status, reply.code]).toEqual([400, 'VALIDATION_ERROR']);
        // 入力した文は、返事に含めない
        expect(JSON.stringify(reply.body)).not.toContain('炭火');
      }
      const section = await call('post', store.path('/menu-sections'), {
        id: randomUUID(),
        name: text,
      });
      expect([section.status, section.code]).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect(await readBasic()).toEqual(basic);
    const { data } = await call<StorePage>('put', store.path('/page'), {
      ...basic,
      headline: '炭火の店 🍗',
    });
    expect(data.basic.headline).toBe('炭火の店 🍗');
  });

  it('店が直した電話が客に出る。見ただけで保存しても、取り込みの値は «店の値» にならない', async () => {
    const store = await createVerifiedStore();
    const { call } = store.manager;
    const { data: page } = await call<StorePage>('get', store.path('/page'));
    expect(page.basic).toMatchObject({
      phone: '+81312340001',
      website: 'https://example.com/old',
      lockNo: 0,
    });
    const first = await call<StorePage>('put', store.path('/page'), {
      ...page.basic,
      headline: '炭火の店',
    });
    expect(first.status).toBe(200);
    expect(first.data.links.every((link) => link.source !== 'owner')).toBe(
      true,
    );
    expect((await call('put', store.path('/page'), page.basic)).code).toBe(
      'EDITED_BY_OTHERS',
    );

    const second = await call<StorePage>('put', store.path('/page'), {
      ...first.data.basic,
      phone: '０３ー１２３４ー９９９９',
    });
    expect(second.data.basic.phone).toBe('+81312349999');
    const profile = await consumer()<{ phone: { e164: string } }>(
      'get',
      `/v1/restaurants/${store.restaurantId}/profile`,
    );
    expect(profile.data.phone.e164).toBe('+81312349999');
    expect(
      (
        await call('put', store.path('/page'), {
          ...second.data.basic,
          phone: '12345678',
        })
      ).status,
    ).toBe(400);
  });

  it('«うちの店では違う» で隠した番号は、客に出ない。戻せる', async () => {
    const store = await createVerifiedStore();
    const { call } = store.manager;
    const visibility = (isHidden: boolean) =>
      call('put', store.path('/page/links/visibility'), {
        kind: 'phone',
        value: '+81312340001',
        isHidden,
      });
    const phone = async () =>
      (
        await consumer()<{ phone: { e164: string } | null }>(
          'get',
          `/v1/restaurants/${store.restaurantId}/profile`,
        )
      ).data.phone?.e164 ?? null;
    expect(await phone()).toBe('+81312340001');
    expect((await visibility(true)).status).toBe(204);
    expect(await phone()).toBeNull();
    await visibility(false);
    expect(await phone()).toBe('+81312340001');
  });

  it('住所は運営が認めたら変わり、取り込みでは書き換わらなくなる', async () => {
    const store = await createVerifiedStore();
    const ask = {
      kind: 'location',
      address: '東京都台東区浅草 1-1-1',
      latitude: 35.71,
      longitude: 139.79,
      reason: '移転した',
    };
    const path = store.path('/change-requests');
    const sent = await store.manager.call<ChangeRequest>('post', path, ask);
    expect(sent.data).toMatchObject({
      status: 'pending',
      before: { address: '東京都' },
    });
    expect((await store.manager.call('post', path, ask)).code).toBe(
      'CHANGE_REQUEST_PENDING',
    );
    expect(
      (
        await store.manager.call('post', path, {
          kind: 'closure',
          closedOn: DATE,
          reason: null,
        })
      ).status,
    ).toBe(403);

    const operator = createTestUser();
    await api.db.operators.create({
      data: { user_id: operator.userId, role: 'support' },
    });
    await passSecondFactor(api, operator);
    const decided = await api.caller({
      authorization: `Bearer ${operator.token}`,
    })('post', `/v1/admin/change-requests/${sent.data.id}/decision`, {
      decision: 'approve',
    });
    expect(decided.status).toBe(204);
    const page = await store.manager.call<StorePage>(
      'get',
      store.path('/page'),
    );
    expect(page.data.master).toMatchObject({
      address: '東京都台東区浅草 1-1-1',
      latitude: 35.71,
      lockedFields: ['address', 'location'],
    });

    // 鍵の掛かった列へは、一般向けの «空いていれば埋める» も «絵の貼り替え» も書かない
    await api.db.$executeRaw`UPDATE restaurants SET country_code = NULL,
      locked_columns = locked_columns || '{image_path}' WHERE id = ${store.restaurantId}::uuid`;
    const filled = await api.db.$transaction((tx) =>
      api.get(RestaurantsRepository).fillMissingAddress(tx, {
        restaurantId: store.restaurantId,
        address: '別の住所',
        countryCode: 'KR',
        subterritoryCode: null,
      }),
    );
    expect(filled).toBe(0);
    const row = await api.db.restaurants.findUniqueOrThrow({
      where: { id: store.restaurantId },
    });
    const after = await api.db.$transaction((tx) =>
      api.get(DishesRepository).createOrGetRestaurant(
        tx,
        {
          google_place_id: row.google_place_id,
          name: 'x',
          name_language_code: 'ja',
          latitude: 0,
          longitude: 0,
          image_path: 'new.jpg',
        },
        row.google_place_id,
        { updateImagePath: true },
      ),
    );
    expect(after).toMatchObject({ name: row.name, image_path: null });
  });
});

describe('閉店', () => {
  it('運営が認めると、一般向けの検索・店舗の詳細・予約に反映し、取り消すと元に戻る', async () => {
    const store = await createVerifiedStore();
    const search = async () =>
      (
        await consumer()<{ restaurant: { id: string } }[]>(
          'get',
          `/v1/restaurants/search?lat=${AT.lat}&lng=${AT.lng}&radius=500&limit=100&q=${encodeURIComponent(store.name)}`,
        )
      ).data.some((hit) => hit.restaurant.id === store.restaurantId);
    const profile = async () =>
      (
        await consumer()<GetRestaurantProfileResponse>(
          'get',
          `/v1/restaurants/${store.restaurantId}/profile`,
        )
      ).data;
    const AT = await profile().then((found) => found.mapCenter);
    expect(await search()).toBe(true);
    expect(await profile()).toMatchObject({
      isClosed: false,
      isManagedByStore: true,
    });

    const operator = createTestUser();
    await api.db.operators.create({
      data: { user_id: operator.userId, role: 'admin' },
    });
    await passSecondFactor(api, operator);
    // 閉店と再開は、二段階認証を設定したオーナーだけが申請できる
    await passSecondFactor(api, store.owner);
    const approve = async (body: object) => {
      const sent = await store.owner.call<ChangeRequest>(
        'post',
        store.path('/closure-requests'),
        body,
      );
      expect(sent.status).toBe(201);
      const decided = await api.caller({
        authorization: `Bearer ${operator.token}`,
      })('post', `/v1/admin/change-requests/${sent.data.id}/decision`, {
        decision: 'approve',
      });
      expect(decided.status).toBe(204);
    };
    await approve({ kind: 'closure', closedOn: DATE, reason: null });
    expect(await search()).toBe(false);
    expect(await profile()).toMatchObject({
      isClosed: true,
      isManagedByStore: false,
      phone: null,
    });

    // 閉店中は、店舗ページの表示と営業再開の申請だけを受け付ける
    const { owner } = store;
    expect((await owner.call('get', store.path('/page'))).status).toBe(200);
    for (const [path, body] of [
      ['/closure-requests', { kind: 'closure', closedOn: DATE, reason: null }],
      ['/change-requests', { kind: 'name', name: '別の店名', reason: null }],
    ] as const) {
      expect((await owner.call('post', store.path(path), body)).code).toBe(
        'STORE_CLOSED',
      );
    }

    await approve({ kind: 'reopening', reason: '移転して再開する' });
    expect(await search()).toBe(true);
    expect(await profile()).toMatchObject({
      isClosed: false,
      phone: { e164: '+81312340001' },
    });
  });
});

describe('営業時間と休み', () => {
  let store: Awaited<ReturnType<typeof createVerifiedStore>>;
  beforeAll(async () => {
    store = await createVerifiedStore();
    const { data } = await store.manager.call<StoreHours>(
      'get',
      store.path('/hours'),
    );
    const saved = await store.manager.call('put', store.path('/hours'), {
      revision: data.revision,
      week: Array.from({ length: 7 }, () => [slot(11, 14), slot(17, 25)]),
      lastOrderFoodMinutes: 60,
      lastOrderDrinkMinutes: 30,
      holidayRule: 'as_weekday',
      isReceptionSame: true,
      lastEntryMinutesBefore: 90,
    });
    expect(saved.status).toBe(200);
  });
  const publicHours = async () =>
    (
      await consumer()<GetRestaurantOpeningHoursResponse>(
        'get',
        `/v1/restaurants/${store.restaurantId}/opening-hours`,
      )
    ).data;
  const saveDay = (body: object) =>
    store.manager.call<{ ids: string[] }>('post', store.path('/special-days'), {
      slots: [],
      note: null,
      publicNote: null,
      ...body,
    });

  it('深夜までの 2 コマが、客の営業時間にそのまま出る', async () => {
    const hours = await publicHours();
    expect(hours).toMatchObject({ sources: ['owner'], exceptions: [] });
    expect(hours.days[3].spans).toEqual([
      { opensAt: '11:00', closesAt: '14:00', crossesMidnight: false },
      { opensAt: '17:00', closesAt: '01:00', crossesMidnight: true },
    ]);
  });

  it('重なる時間・逆さの時間は受けない', async () => {
    const { data } = await store.manager.call<StoreHours>(
      'get',
      store.path('/hours'),
    );
    const reply = await store.manager.call('put', store.path('/hours'), {
      revision: data.revision,
      week: [
        [slot(11, 15), slot(14, 20)],
        ...Array.from({ length: 6 }, () => []),
      ],
      lastOrderFoodMinutes: null,
      lastOrderDrinkMinutes: null,
      holidayRule: 'closed',
      isReceptionSame: true,
      lastEntryMinutesBefore: 60,
    });
    expect([reply.status, reply.code]).toEqual([422, 'HOURS_INVALID']);
  });

  it('予約のある日を休みにすると、先に件数を見せる。認めた後に増えたら断る', async () => {
    const reserve = (minutePast: number) =>
      store.manager.call(
        'post',
        store.path('/mutations'),
        store.mutation(
          store.newReservation({ startMs: store.at(18, minutePast) }),
        ),
      );
    expect((await reserve(0)).status).toBe(200);
    const change = {
      dates: [DATE],
      kind: 'closed',
      slots: [],
      note: '設備の点検',
      publicNote: '臨時休業',
    };
    const impact = await store.manager.call<ReservationImpact>(
      'post',
      store.path('/special-days/impact'),
      change,
    );
    expect(impact.data.count).toBe(1);
    expect(impact.data.reservations[0].serviceDate).toBe(DATE);
    // 客の名前は、予約を見られる人にだけ
    expect(
      (await saveDay({ ...change, acknowledgedReservations: 0 })).code,
    ).toBe('RESERVATIONS_AFFECTED');
    await reserve(15);
    expect(
      (await saveDay({ ...change, acknowledgedReservations: 1 })).code,
    ).toBe('RESERVATIONS_AFFECTED');
    const saved = await saveDay({ ...change, acknowledgedReservations: 2 });
    expect(saved.status).toBe(201);
    expect((await publicHours()).exceptions).toEqual([
      { date: DATE, spans: [] },
    ]);
    const booking = await api.caller()(
      'get',
      `/v1/restaurants/${store.restaurantId}/booking/slots?date=${DATE}&partySize=2`,
    );
    expect(JSON.stringify(booking.data)).not.toContain('"startMs"');

    await store.manager.call('post', store.path('/special-days/remove'), {
      ids: saved.data.ids,
    });
    expect((await publicHours()).exceptions).toEqual([]);
  });

  it('営業時間を変える前に、営業時間外になる予約だけを数える。保存はしない', async () => {
    // 前の確認で入れた 18 時台の 2 組。夜の営業をやめると時間外になる
    const impact = (body: object) =>
      store.manager.call<ReservationImpact>(
        'post',
        store.path('/hours/impact'),
        body,
      );
    const lunchOnly = {
      week: Array.from({ length: 7 }, () => [slot(11, 14)]),
      holidayRule: 'as_weekday',
    };
    const { status, data } = await impact(lunchOnly);
    expect([status, data.count, data.covers]).toEqual([200, 2, 4]);
    expect(data.reservations.map(({ serviceDate }) => serviceDate)).toEqual([
      DATE,
      DATE,
    ]);
    const unchanged = {
      ...lunchOnly,
      week: Array.from({ length: 7 }, () => [slot(11, 14), slot(17, 25)]),
    };
    expect((await impact(unchanged)).data.count).toBe(0);
    expect((await publicHours()).days[3].spans).toHaveLength(2);
  });

  it('特別営業と祝日の休みも、客に見える', async () => {
    const day = addDays(DATE, 1);
    const saved = await saveDay({
      dates: [day],
      kind: 'special_hours',
      slots: [{ startMinute: 15 * 60, endMinute: 22 * 60 }],
    });
    expect(saved.status).toBe(201);
    expect((await publicHours()).exceptions).toEqual([
      {
        date: day,
        spans: [
          { opensAt: '15:00', closesAt: '22:00', crossesMidnight: false },
        ],
      },
    ]);
    let holiday = addDays(DATE, 10);
    while (!japaneseHolidayName(holiday)) holiday = addDays(holiday, 1);
    const past = await saveDay({ dates: ['2020-01-01'], kind: 'closed' });
    expect(past.code).toBe('DATE_IN_PAST');

    await store.manager.call('put', store.path('/special-days/holiday-rule'), {
      holidayRule: 'closed',
    });
    const calendar = await store.manager.call<StoreCalendar>(
      'get',
      store.path(`/special-days?from=${holiday}&to=${holiday}`),
    );
    expect(calendar.data.days).toMatchObject([
      { date: holiday, holidayName: japaneseHolidayName(holiday), hours: [] },
    ]);
    const stored = await api.db.restaurant_hours_exceptions.count({
      where: {
        restaurant_id: store.restaurantId,
        exception_date: new Date(`${holiday}T00:00:00Z`),
        is_closed: true,
      },
    });
    expect(stored).toBe(1);
  });

  it('取り込んだ営業時間のままでも、入れた休みだけは客に出る', async () => {
    const other = await createVerifiedStore();
    await other.manager.call('post', other.path('/special-days'), {
      dates: [DATE],
      kind: 'closed',
      slots: [],
      note: null,
      publicNote: null,
    });
    const reply = await consumer()<GetRestaurantOpeningHoursResponse>(
      'get',
      `/v1/restaurants/${other.restaurantId}/opening-hours`,
    );
    expect(reply.data).toMatchObject({
      days: [],
      exceptions: [{ date: DATE, spans: [] }],
    });
  });

  it('連携先があれば、変えたことが送信待ちに積まれる', async () => {
    const connectionId = randomUUID();
    await api.db.channel_connections.create({
      data: {
        id: connectionId,
        store_id: store.storeId,
        kind: 'site_controller',
        adapter: 'mock',
        status: 'active',
      },
    });
    await saveDay({ dates: [addDays(DATE, 3)], kind: 'closed' });
    const waiting = await api.db.outbox.findMany({
      where: { store_id: store.storeId, topic: 'channel.store_info' },
    });
    expect(waiting).toEqual([
      expect.objectContaining({
        connection_id: connectionId,
        coalesce_key: connectionId,
      }),
    ]);
  });
});

describe('ネット受付の規則', () => {
  it('保存する前に «客からこう見える» を出し、本人確認の前は受付を始められない', async () => {
    const store = await createTestStore(api);
    const { call } = store.manager;
    const { data: rules } = await call<StoreReception>(
      'get',
      store.path('/reception'),
    );
    const { webPausedUntilMs: _paused, isVerified, ...input } = rules;
    expect(isVerified).toBe(false);
    const preview = await call<ReceptionPreview>(
      'post',
      store.path('/reception/preview'),
      { ...input, slotMinutes: 60, webLeadMinutes: 0 },
    );
    expect(preview.status).toBe(200);
    const [first] = preview.data.days;
    expect(first.after.length).toBeLessThan(first.before.length);
    expect(first.after).toContain(18 * 60);

    const off = await call<StoreReception>('put', store.path('/reception'), {
      ...input,
      webEnabled: false,
      durations: [
        {
          minParty: 1,
          maxParty: 2,
          durationMinutes: 90,
          shortMinutes: null,
        },
        {
          minParty: 3,
          maxParty: 8,
          durationMinutes: 120,
          shortMinutes: null,
        },
      ],
      cancelPolicyText: '前日までにご連絡ください',
    });
    expect(off.data).toMatchObject({
      webEnabled: false,
      durations: [{ durationMinutes: 90 }, { durationMinutes: 120 }],
    });
    const { data } = off;
    const on = await call('put', store.path('/reception'), {
      ...input,
      revision: data.revision,
      webEnabled: true,
    });
    expect(on.code).toBe('NOT_READY_TO_PUBLISH');
    const overlapped = await call('put', store.path('/reception'), {
      ...input,
      revision: data.revision,
      durations: [
        { minParty: 1, maxParty: 4, durationMinutes: 90 },
        { minParty: 4, maxParty: 8, durationMinutes: 120 },
      ],
    });
    expect(overlapped.status).toBe(400);
  });

  it('短い滞在時間の案内は初期値では無効で、配席を確定する時刻は保存した値で動く（#2298）', async () => {
    const store = await createTestStore(api);
    const { call } = store.manager;
    const { data: rules } = await call<StoreReception>(
      'get',
      store.path('/reception'),
    );
    const { webPausedUntilMs: _paused, isVerified: _is, ...input } = rules;
    expect(input).toMatchObject({
      durations: [],
      freezeMinutesBeforeOpen: 120,
    });
    const save = (body: object) =>
      call<StoreReception>('put', store.path('/reception'), {
        ...input,
        ...body,
      });
    const stay = { minParty: 1, maxParty: 4, durationMinutes: 120 };
    // 短い滞在時間を送らない画面からの保存では、案内を始めない
    const plain = await save({ durations: [stay] });
    expect(plain.data.durations).toEqual([{ ...stay, shortMinutes: null }]);

    const { revision } = plain.data;
    const saved = await save({
      revision,
      durations: [{ ...stay, shortMinutes: 90 }],
      freezeMinutesBeforeOpen: 1440,
    });
    expect(saved.data).toMatchObject({
      durations: [{ shortMinutes: 90 }],
      freezeMinutesBeforeOpen: 1440,
    });
    const state = await store.readLedger();
    expect(state.settings.freezeMinutesBeforeOpen).toBe(1440);
    expect(state.durationRules[0].shortMinutes).toBe(90);

    // この項目を持たない版の画面から保存しても、いまの値を初期値へ戻さない
    const { freezeMinutesBeforeOpen: _freeze, ...old } = input;
    const kept = await call<StoreReception>('put', store.path('/reception'), {
      ...old,
      revision: saved.data.revision,
    });
    expect(kept.data.freezeMinutesBeforeOpen).toBe(1440);

    for (const refused of [
      { durations: [{ ...stay, shortMinutes: 120 }] },
      { freezeMinutesBeforeOpen: 2881 },
      { freezeMinutesBeforeOpen: -1 },
    ]) {
      const reply = await save({ revision: kept.data.revision, ...refused });
      expect([reply.status, reply.code]).toEqual([400, 'VALIDATION_ERROR']);
    }

    // 開店の 1 日前になった分に、まだ来ていない翌日の配席を確定する。その前の分では確定しない
    const clock = api.get(LedgerClock);
    const dayBefore = store.at(17, 0) - 1440 * 60_000;
    await clock.runAll(dayBefore - 60_000);
    expect((await store.readLedger()).day?.state ?? 'open').toBe('open');
    await clock.runAll(dayBefore);
    expect((await store.readLedger()).day?.state).toBe('frozen');
  });
});

describe('卓とフロア', () => {
  const inputOf = (floor: StoreFloor): FloorInput => {
    const { upcoming: _upcoming, ...rest } = floor;
    return rest;
  };
  const load = async (store: TestStore) =>
    (await store.manager.call<StoreFloor>('get', store.path('/floor'))).data;

  it('名前の入れ替え・卓の追加・くっつく卓が 1 回で保存できる。古い画面からは上書きできない', async () => {
    const store = await createTestStore(api);
    const before = await load(store);
    const [t1, t2, counter] = before.tables;
    const id = randomUUID();
    const input = {
      ...inputOf(before),
      tables: [
        { ...t1, name: 'T2' },
        { ...t2, name: 'T1' },
        counter,
        { ...t1, id, name: '個室', minParty: 4, maxParty: 8, posX: 400 },
      ],
      groups: [
        {
          id: randomUUID(),
          name: null,
          tableIds: [t1.id, t2.id],
          minParty: 5,
          maxParty: 8,
        },
      ],
    };
    const saved = await store.manager.call<StoreFloor>(
      'put',
      store.path('/floor'),
      input,
    );
    expect(saved.status).toBe(200);
    expect(saved.data.tables.map((table) => table.name)).toEqual([
      'T2',
      'T1',
      'C1',
      '個室',
    ]);
    expect(saved.data.groups[0].tableIds.sort()).toEqual([t1.id, t2.id].sort());
    expect(
      (await store.manager.call('put', store.path('/floor'), input)).code,
    ).toBe('EDITED_BY_OTHERS');
  });

  it('これからの予約がある卓は外せない。別の店の卓も書き換えられない', async () => {
    const store = await createTestStore(api);
    await store.manager.call(
      'post',
      store.path('/mutations'),
      store.mutation(
        store.newReservation({
          startMs: store.at(18),
          tableIds: [store.tableIds[0]],
        }),
      ),
    );
    const before = await load(store);
    expect(before.upcoming[store.tableIds[0]]).toBe(1);
    const removed = await store.manager.call('put', store.path('/floor'), {
      ...inputOf(before),
      tables: before.tables.slice(1),
      groups: [],
    });
    expect(removed.code).toBe('RESERVATIONS_AFFECTED');

    const other = await createTestStore(api);
    const theirs = (await load(other)).tables[0];
    const stolen = await store.manager.call('put', store.path('/floor'), {
      ...inputOf(before),
      tables: [
        ...before.tables,
        { ...before.tables[0], id: theirs.id, name: '横取り' },
      ],
    });
    expect(stolen.status).toBeGreaterThanOrEqual(400);
    expect((await load(other)).tables[0]).toEqual(theirs);
    expect(
      (await other.staff.call('put', other.path('/floor'), {})).status,
    ).toBe(403);
  });
});

describe('リンクと QR', () => {
  it('予約ページの住所は 1 つの店だけ。経路ごとのリンクを作り、止められる', async () => {
    const store = await createVerifiedStore();
    const { call } = store.manager;
    const slug = `sakaba-${store.storeId.slice(0, 6)}`;
    const save = (value: string, of: TestStore = store) =>
      of.manager.call('put', of.path('/booking-links/slug'), { slug: value });
    expect((await save(slug)).status).toBe(204);
    const rival = await createVerifiedStore();
    expect((await save(slug.toUpperCase(), rival)).code).toBe('SLUG_TAKEN');
    expect((await save('admin', rival)).status).toBe(400);

    const id = randomUUID();
    const create = () =>
      call<EntryLink>('post', store.path('/booking-links'), {
        id,
        name: '公式アカウント',
      });
    const link = (await create()).data;
    expect((await create()).data).toEqual(link);
    expect(link.code).toMatch(/^[2-9a-z]{8}$/);
    expect(
      (
        await call('patch', store.path(`/booking-links/${id}`), {
          isActive: false,
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await rival.manager.call('patch', rival.path(`/booking-links/${id}`), {
          isActive: true,
        })
      ).code,
    ).toBe('REFERENCE_NOT_FOUND');
    const links = await call<StoreLinks>('get', store.path('/booking-links'));
    expect(links.data).toMatchObject({
      slug,
      isPublished: true,
      restaurantId: store.restaurantId,
      links: [{ id, isActive: false }],
    });
    const guest = await api.caller()('get', `/v1/restaurants/${slug}/booking`);
    expect(guest.status).toBe(200);
  });
});

describe('同時に届いた保存', () => {
  it('同じ内容が同時に届いても 1 件だけ登録し、どちらにも同じ結果を返す', async () => {
    const store = await createVerifiedStore();
    const { call } = store.manager;
    const id = randomUUID();
    const links = await Promise.all(
      ['公式アカウント', '公式アカウント'].map((name) =>
        call<EntryLink>('post', store.path('/booking-links'), { id, name }),
      ),
    );
    expect(links.map((reply) => reply.status)).toEqual([201, 201]);
    expect(links[1].data).toEqual(links[0].data);
    // ほかの店の ID を渡しても、その店のリンクは返らない
    const rival = await createVerifiedStore();
    const stolen = await rival.manager.call(
      'post',
      rival.path('/booking-links'),
      { id, name: '公式アカウント' },
    );
    expect(stolen.code).toBe('ALREADY_EXISTS');

    const contacts = await Promise.all(
      [1, 2].map(() =>
        store.owner.call<AlertContactResult>(
          'post',
          store.path('/setup/contacts'),
          { email: 'shop@example.com' },
        ),
      ),
    );
    expect(contacts[0].data.contact.id).toEqual(expect.any(String));
    expect(contacts[1].data).toEqual(contacts[0].data);
  });

  it('店の紹介の最初の保存が 2 人同時なら、後の 1 人に見直しを求める', async () => {
    const store = await createVerifiedStore();
    const { data: page } = await store.manager.call<StorePage>(
      'get',
      store.path('/page'),
    );
    const replies = await Promise.all(
      [store.manager, store.owner].map((person, index) =>
        person.call('put', store.path('/page'), {
          ...page.basic,
          headline: `紹介文 ${index}`,
        }),
      ),
    );
    expect(replies.map((reply) => reply.code).sort()).toEqual([
      'EDITED_BY_OTHERS',
      null,
    ]);
  });
});

describe('権限', () => {
  it('見るだけの人・ホールの人は、店の設定を開けない', async () => {
    const store = await createTestStore(api);
    for (const path of ['/hours', '/page', '/reception', '/floor', '/setup']) {
      for (const person of [store.viewer, store.staff]) {
        expect((await person.call('get', store.path(path))).status).toBe(403);
      }
    }
  });
});
