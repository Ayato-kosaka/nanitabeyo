import { randomUUID } from 'node:crypto';
import type {
  DayReport,
  DiscoveryReport,
  ReservationReport,
  StoreActionInput,
  WeekReport,
} from '@shared/contracts/analytics';
import { addDays, dayOfWeek, toInstant } from '@shared/domain/serviceDate';
import { MetricsRollup } from '../../src/v1/business/analytics/metrics-rollup.service';
import { readStoreDay } from '../../src/v1/business/analytics/store-day';
import { startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  addPastReservation,
  type PastReservation,
} from './support/past-reservation';
import {
  createTestRestaurant,
  createTestStore,
  type TestStore,
} from './support/store';

const TIME_ZONE = 'Asia/Tokyo';
let api: TestApi;
let store: TestStore;
/** 店のいまの営業日 */
let today: string;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
beforeEach(async () => {
  store = await createTestStore(api);
  ({ today } = await readStoreDay(api.db, {
    storeId: store.storeId,
    timezone: TIME_ZONE,
  }));
});

const daysAgo = (days: number) => addDays(today, -days);
const timeOn = (date: string, hour: number) =>
  toInstant(date, hour * 60, TIME_ZONE);

const past = (serviceDate: string, extra?: PastReservation) =>
  addPastReservation(api, store.storeId, serviceDate, extra);
const declined = (
  date: string,
  hour: number | null,
  reason = 'full',
  recoveredBy: string | null = null,
) =>
  api.db.declined_requests.create({
    data: {
      store_id: store.storeId,
      service_date: new Date(date),
      start_minute: hour === null ? null : hour * 60,
      party_size: 3,
      source: 'store_page',
      reason,
      recovered_reservation_id: recoveredBy,
    },
  });
const week = async (suffix = '', call = store.owner.call) => {
  const reply = await call<WeekReport>(
    'get',
    store.path(`/analytics/week${suffix}`),
  );
  if (reply.status !== 200) throw new Error(JSON.stringify(reply.body));
  return reply.data;
};
const bookings = async (from: string, to: string, call = store.owner.call) => {
  const reply = await call<ReservationReport>(
    'get',
    store.path(`/analytics/reservations?from=${from}&to=${to}`),
  );
  if (reply.status !== 200) throw new Error(JSON.stringify(reply.body));
  return reply.data;
};

describe('今週のまとめ', () => {
  it('始めたばかりの店舗では 0 と «まだ比べられない» を分け、権限の無い人には見せない', async () => {
    expect(await week()).toMatchObject({
      from: daysAgo(7),
      to: daysAgo(1),
      recordedFrom: null,
      comparableFrom: null,
      visits: { current: { groups: 0, people: 0 }, previous: null },
      upcoming: { groups: 0, usualPeople: null },
      noShow: { groups: 0, base: 0, previous: null },
      discovery: null,
      sales: null,
      action: { kind: 'none' },
    });
    const { status } = await store.staff.call(
      'get',
      store.path('/analytics/week'),
    );
    expect(status).toBe(403);
    const future = await store.owner.call(
      'get',
      store.path(`/analytics/week?to=${today}`),
    );
    expect(future.status).toBe(400);
  });

  it('昨日までの 7 日と、その前の 7 日を比べる。今日の来店は入れない', async () => {
    await past(daysAgo(14), { people: 4, bill: 8000 });
    await past(daysAgo(8), { people: 2 });
    await past(daysAgo(7), { people: 3, bill: 9000 });
    await past(daysAgo(1), { people: 5, bill: 21000, source: 'walk_in' });
    await past(daysAgo(1), { people: 9, status: 'no_show' });
    await past(daysAgo(3), { people: 9, status: 'cancelled' });
    await past(today, { people: 7 });
    const report = await week();
    expect(report).toMatchObject({
      isLatest: true,
      recordedFrom: daysAgo(14),
      comparableFrom: null,
      visits: {
        current: { groups: 2, people: 8 },
        previous: { groups: 2, people: 6 },
        lastYear: null,
      },
      // 飛び込みは、来なかった割合の分母に入れない
      noShow: { groups: 1, base: 2, previous: { groups: 0, base: 2 } },
      sales: {
        current: { amount: 30000, currency: 'JPY', groups: 2, people: 8 },
        previous: { amount: 8000, groups: 1, people: 4 },
      },
      hidden: [],
    });
    expect(report.days).toHaveLength(7);
    expect(report.days[0]).toEqual({
      date: daysAgo(7),
      people: 3,
      groups: 1,
      previousPeople: 4,
    });
    // 1 週前へ戻ると、それより前の記録が無いので比べない
    const before = await week(`?to=${daysAgo(8)}`);
    expect(before).toMatchObject({
      isLatest: false,
      visits: { current: { people: 6 }, previous: null },
      comparableFrom: today,
      action: null,
    });
  });

  it('売上は、権限の無い役割には出さず、出していないことを伝える', async () => {
    await past(daysAgo(1), { bill: 5000 });
    await api.db.role_permission_overrides.create({
      data: {
        organization_id: store.organizationId,
        role: 'manager',
        permission: 'analytics:read_sales',
        allowed: false,
        updated_by: store.owner.userId,
      },
    });
    const { sales, hidden } = await week('', store.manager.call);
    expect({ sales, hidden }).toEqual({ sales: null, hidden: ['sales'] });
  });

  it('これからの 7 日は、過去 4 週の «同じ時点で入っていた数» と比べる', async () => {
    await past(daysAgo(29));
    const target = addDays(today, 3);
    for (const weeks of [1, 2, 3, 4]) {
      const date = addDays(target, -7 * weeks);
      await past(date, { people: 10, lead: 5 });
      // 当日に入った予約と、もう取り消されていた予約は «同じ時点» には無い
      await past(date, { people: 10, lead: 0 });
      await past(date, {
        people: 10,
        lead: 9,
        status: 'cancelled',
        cancelledDaysBefore: 6,
      });
      // その時点ではまだ入っていて、あとで取り消された予約は数える
      await past(date, {
        people: 2,
        lead: 9,
        status: 'cancelled',
        cancelledDaysBefore: 1,
      });
    }
    await past(target, { people: 4, status: 'confirmed', lead: 8 });
    expect(await week()).toMatchObject({
      upcoming: {
        from: today,
        to: addDays(today, 6),
        groups: 1,
        people: 4,
        usualPeople: 12,
      },
      action: {
        kind: 'fill_day',
        date: target,
        people: 4,
        usualPeople: 12,
        hasCoupon: false,
      },
    });
  });

  it('満席で断った数だけを数え、いちばん多い曜日と時を勧めに使う', async () => {
    const date = daysAgo(2);
    await declined(date, 19);
    await declined(date, 19, 'arrival_limit');
    await declined(daysAgo(4), 20);
    await declined(date, 3, 'outside_hours');
    await declined(daysAgo(9), 19);
    await past(daysAgo(20));
    const report = await week();
    expect(report.declined).toEqual({
      groups: 3,
      recovered: 0,
      previousGroups: 1,
    });
    expect(report.action).toEqual({
      kind: 'add_seats',
      groups: 3,
      dayOfWeek: dayOfWeek(date),
      hour: 19,
    });
    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { web_enabled: false },
    });
    expect((await week()).action).toEqual({ kind: 'reopen_web' });
  });
});

describe('日報', () => {
  const day = async (date?: string, call = store.owner.call) => {
    const reply = await call<DayReport>(
      'get',
      store.path(`/analytics/day${date ? `?date=${date}` : ''}`),
    );
    if (reply.status !== 200) throw new Error(JSON.stringify(reply.body));
    return reply.data;
  };

  it('記録のない日は 0 と空で返し、未来の日と権限のない人は断る', async () => {
    expect(await day()).toMatchObject({
      date: today,
      today,
      isOver: false,
      totals: { booked: { groups: 0, people: 0 } },
      lastWeek: null,
      hours: [],
      courses: [],
      stay: null,
      sales: null,
      notes: [],
      unsettled: { groups: 0, people: 0 },
      next: { date: addDays(today, 1), groups: 0 },
    });
    const status = async (suffix: string, call = store.owner.call) =>
      (await call('get', store.path(`/analytics/day${suffix}`))).status;
    expect(await status(`?date=${addDays(today, 1)}`)).toBe(400);
    expect(await status('?date=2026-02-30')).toBe(400);
    expect(await status('', store.staff.call)).toBe(403);
  });

  it('同じ日の «予約の分析» と同じ数値になる。深夜の来店は前の営業日に入れる', async () => {
    const date = daysAgo(1);
    await past(daysAgo(8), { people: 3, bill: 6000 });
    const visit = await past(date, { people: 4, bill: 20000, hour: 18 });
    await past(date, { people: 2, hour: 25, source: 'walk_in' });
    await past(date, { people: 9, status: 'no_show' });
    await past(date, { people: 9, status: 'cancelled' });
    await past(date, { people: 5, status: 'confirmed' });
    // 翌日・前日・削除した予約は入らない
    await past(today, { people: 6, status: 'confirmed', hour: 26 });
    await past(daysAgo(2));
    await past(date, { status: 'deleted' });
    await declined(date, 19);
    await declined(date, 3, 'outside_hours');
    await api.db.reservation_courses.create({
      data: {
        reservation_id: visit,
        name: '季節のコース',
        quantity: 4,
      },
    });
    const report = await day(date);
    expect(report).toMatchObject({
      isOver: true,
      totals: {
        booked: { groups: 5, people: 29 },
        visited: { groups: 2, people: 6 },
        cancelled: 1,
        noShow: 1,
      },
      lastWeek: {
        date: daysAgo(8),
        visited: { groups: 1, people: 3 },
        sales: { amount: 6000 },
      },
      hours: [
        { hour: 18, groups: 1, people: 4 },
        { hour: 25, groups: 1, people: 2 },
      ],
      courses: [{ name: '季節のコース', quantity: 4, groups: 1 }],
      declined: { groups: 1, others: 1 },
      unsettled: { groups: 1, people: 5 },
      next: { groups: 1, people: 6 },
      sales: { amount: 20000, currency: 'JPY', groups: 1 },
    });
    const same = await bookings(date, date);
    const { totals, channels, guests, stay, sales } = report;
    expect({ totals, channels, guests, stay, sales }).toEqual({
      totals: same.totals,
      channels: same.channels,
      guests: same.guests,
      stay: same.stay,
      sales: same.sales,
    });
  });
});

describe('予約の分析', () => {
  it('入口・曜日と時刻・人数・予約した時期・来なかった数', async () => {
    const [from, to] = [daysAgo(7), daysAgo(1)];
    await past(daysAgo(1), { source: 'store_page', people: 2, lead: 0 });
    await past(daysAgo(1), {
      source: 'store_page',
      people: 9,
      lead: 3,
      status: 'no_show',
    });
    await past(daysAgo(2), {
      source: 'phone',
      people: 10,
      lead: 40,
      bill: 50000,
    });
    await past(daysAgo(2), { source: 'walk_in', people: 1, lead: 0, hour: 21 });
    await past(daysAgo(3), { source: 'phone', status: 'cancelled' });
    // 店舗が受けなかったもの・消したもの・期間の外は入らない
    await past(daysAgo(3), { status: 'cancelled', confirmed: false });
    await past(daysAgo(3), { status: 'deleted' });
    await past(daysAgo(8));
    const report = await bookings(from, to);
    expect(report).toMatchObject({
      totals: {
        booked: { groups: 5, people: 24 },
        visited: { groups: 3, people: 13 },
        cancelled: 1,
        noShow: 1,
        noShowBase: 3,
      },
      previous: null,
      channels: [
        { source: 'phone', groups: 2, people: 12, cancelled: 1, noShow: 0 },
        {
          source: 'store_page',
          groups: 2,
          people: 11,
          cancelled: 0,
          noShow: 1,
        },
        { source: 'walk_in', groups: 1 },
      ],
      partySizes: [
        { size: 1, groups: 1 },
        { size: 2, groups: 1 },
        { size: 8, groups: 1 },
      ],
      leadTimes: [
        { lead: 'same_day', groups: 1 },
        { lead: 'one_to_three', groups: 2 },
        { lead: 'over_thirty', groups: 1 },
      ],
      stay: { averageMinutes: 90, groups: 3 },
      sales: { amount: 50000, groups: 1, people: 10 },
      openDays: [1, 1, 1, 1, 1, 1, 1],
    });
    expect(report.slots).toHaveLength(3);
    expect(report.slots).toContainEqual({
      dayOfWeek: dayOfWeek(daysAgo(2)),
      hour: 21,
      groups: 1,
      people: 1,
    });
    // 席は T1・T2・C1 の 10 席、営業は 17〜23 時の 6 時間
    const used = report.occupancy.find(
      (row) => row.dayOfWeek === dayOfWeek(daysAgo(2)),
    );
    expect(used).toMatchObject({
      usedSeatMinutes: 11 * 90,
      openSeatMinutes: 10 * 360,
    });
  });

  it('深夜 1 時の予約は、前の営業日の 25 時に入る', async () => {
    await past(daysAgo(2), { hour: 25 });
    const { slots } = await bookings(daysAgo(7), daysAgo(1));
    expect(slots).toEqual([
      { dayOfWeek: dayOfWeek(daysAgo(2)), hour: 25, groups: 1, people: 2 },
    ]);
  });

  it('初めてと 2 回目以降。まとめた顧客と、引き継いだ来店の回数も見る', async () => {
    const guest = async (data: object = {}) =>
      (
        await api.db.guests.create({
          data: {
            organization_id: store.organizationId,
            name: '客',
            ...data,
          },
        })
      ).id;
    const [regular, root, known, newcomer] = [
      await guest(),
      await guest(),
      await guest({ imported_visit_count: 4 }),
      await guest(),
    ];
    const merged = await guest({ merged_into_id: root });
    await past(daysAgo(40), { guestId: regular });
    await past(daysAgo(50), { guestId: merged });
    for (const guestId of [regular, root, known, newcomer, undefined]) {
      await past(daysAgo(2), { guestId });
    }
    const { guests } = await bookings(daysAgo(7), daysAgo(1));
    expect(guests).toEqual({ first: 1, repeat: 3, unknown: 1 });
  });

  it('断った理由と時刻。臨時休業の日は営業日に数えない', async () => {
    await declined(daysAgo(2), 19);
    await declined(daysAgo(2), null, 'no_table_for_party');
    await declined(daysAgo(2), 9, 'outside_hours');
    await api.db.calendar_overrides.create({
      data: {
        store_id: store.storeId,
        service_date: new Date(daysAgo(3)),
        kind: 'closed',
        created_by: store.owner.userId,
      },
    });
    const report = await bookings(daysAgo(7), daysAgo(1));
    expect(report.declined).toMatchObject({
      groups: 2,
      people: 6,
      recovered: 0,
      reasons: [
        { reason: 'full', groups: 1 },
        { reason: 'no_table_for_party', groups: 1 },
      ],
      slots: [{ hour: 19, groups: 1, people: 3 }],
    });
    expect(report.openDays[dayOfWeek(daysAgo(3))]).toBe(0);
  });

  it('満席で断った組の推移は、0 件の日も並べ、直前の同じ日数の期間と比べる（#2303）', async () => {
    await declined(daysAgo(5), 18);
    await declined(daysAgo(2), 19);
    await declined(daysAgo(2), 20);
    await declined(daysAgo(2), 9, 'outside_hours');
    const read = async () => {
      const { declined, moved, seatingDays } = await bookings(
        daysAgo(3),
        daysAgo(1),
      );
      return { declined, moved, seatingDays };
    };
    const none = { groups: 0, people: 0, confirmed: 0 };
    // 直前の期間に予約の記録が無い間は、比べない
    expect(await read()).toMatchObject({
      declined: { groups: 2, previousGroups: null },
      moved: { ...none, previousGroups: null },
      seatingDays: [
        { date: daysAgo(3), declined: 0, moved: 0 },
        { date: daysAgo(2), declined: 2, moved: 0 },
        { date: daysAgo(1), declined: 0, moved: 0 },
      ],
    });
    await past(daysAgo(20));
    expect(await read()).toMatchObject({
      declined: { groups: 2, previousGroups: 1 },
      moved: { ...none, previousGroups: 0 },
    });
  });

  it('期間がおかしければ断る', async () => {
    for (const [from, to] of [
      [today, daysAgo(1)],
      [daysAgo(400), today],
    ]) {
      const reply = await store.owner.call(
        'get',
        store.path(`/analytics/reservations?from=${from}&to=${to}`),
      );
      expect(reply.status).toBe(400);
    }
  });
});

describe('同じ数を、どの画面でも同じに表示する', () => {
  it('お断りの後に予約できた組は、元に戻して削除した予約を数えない（#2303）', async () => {
    const date = daysAgo(1);
    await declined(date, 19);
    for (const status of ['left', 'cancelled', 'deleted'] as const) {
      await declined(date, 19, 'full', await past(date, { status }));
    }
    const reply = await store.owner.call<DayReport>(
      'get',
      store.path(`/analytics/day?date=${date}`),
    );
    const counts = { groups: 4, recovered: 2 };
    expect((await week()).declined).toMatchObject(counts);
    expect((await bookings(date, date)).declined).toMatchObject(counts);
    expect(reply.data.declined).toMatchObject(counts);
  });

  it('時差のある店舗で、飛び込み・取り消し・深夜・統合した顧客があっても、週・期間・日ごとの合計が一致する', async () => {
    // 夕方の来店が、協定世界時では翌日になる地域
    const timeZone = 'America/New_York';
    await api.db.stores.update({
      where: { id: store.storeId },
      data: { timezone: timeZone },
    });
    const { today: localDay } = await readStoreDay(api.db, {
      storeId: store.storeId,
      timezone: timeZone,
    });
    const back = (days: number) => addDays(localDay, -days);
    const add = (days: number, extra: PastReservation) =>
      past(back(days), { ...extra, timeZone });
    const newGuest = (mergedInto?: string) =>
      api.db.guests.create({
        data: {
          organization_id: store.organizationId,
          name: '見本',
          merged_into_id: mergedInto,
        },
      });
    const kept = await newGuest();
    const merged = await newGuest(kept.id);
    // 期間の外。いまの営業日と 8 日前
    await add(0, { people: 7, hour: 0 });
    await add(8, { people: 7, hour: 23 });
    // 統合された側の顧客で来店した後に、統合した側の顧客で来店した
    await add(7, { people: 2, hour: 0, guestId: merged.id });
    await add(1, { people: 3, hour: 20, guestId: kept.id, bill: 9000 });
    await add(4, { people: 4, hour: 23, source: 'walk_in' });
    await add(4, { people: 5, hour: 25, source: 'walk_in', bill: 12000 });
    await add(4, { people: 6, status: 'cancelled' });
    await add(3, { people: 8, status: 'no_show' });
    await add(3, { people: 9, status: 'deleted' });

    const report = await week();
    const period = await bookings(back(7), back(1));
    const days: DayReport[] = [];
    for (let ago = 7; ago >= 1; ago -= 1) {
      const reply = await store.owner.call<DayReport>(
        'get',
        store.path(`/analytics/day?date=${back(ago)}`),
      );
      days.push(reply.data);
    }
    expect([report.from, report.to]).toEqual([back(7), back(1)]);
    expect(period.totals).toMatchObject({
      booked: { groups: 6, people: 28 },
      visited: { groups: 4, people: 14 },
      cancelled: 1,
      noShow: 1,
    });
    expect(period.guests).toEqual({ first: 1, repeat: 1, unknown: 2 });
    expect(report.visits.current).toEqual(period.totals.visited);
    expect(report.noShow.groups).toBe(period.totals.noShow);
    expect(report.sales?.current.amount).toBe(21000);
    expect(period.sales?.amount).toBe(21000);
    expect(
      report.days.map(({ date, groups, people }) => ({ date, groups, people })),
    ).toEqual(days.map(({ date, totals }) => ({ date, ...totals.visited })));
    expect(days.map(({ totals }) => totals.visited.people)).toEqual([
      2, 0, 0, 9, 0, 0, 3,
    ]);
    // 深夜 1 時の来店は、前の営業日の 25 時
    expect(days[3].hours).toEqual([
      { hour: 23, groups: 1, people: 4 },
      { hour: 25, groups: 1, people: 5 },
    ]);
    const total = (pick: (day: DayReport) => number) =>
      days.reduce((sum, day) => sum + pick(day), 0);
    expect(total((day) => day.totals.booked.people)).toBe(28);
    expect(total((day) => day.totals.cancelled)).toBe(1);
    expect(total((day) => day.totals.noShow)).toBe(1);
    expect(total((day) => day.sales?.amount ?? 0)).toBe(21000);
  });
});

describe('«なに食べよ» での動き', () => {
  let restaurantId: string;
  const link = async () => {
    restaurantId = await createTestRestaurant(api, '動きを見る店');
    await api.db.stores.update({
      where: { id: store.storeId },
      data: {
        restaurant_id: restaurantId,
        verification_status: 'verified',
        verified_at: new Date(),
      },
    });
  };
  const createPost = async () => {
    const category = `test-${randomUUID().slice(0, 8)}`;
    await api.db.$executeRaw`
      INSERT INTO dish_categories (id, label_en, labels, image_url, tags)
      VALUES (${category}, 'Test', '{"ja": "試しの一皿"}'::jsonb, '', '{}')`;
    const dish = await api.db.dishes.create({
      data: { restaurant_id: restaurantId, category_id: category },
    });
    return api.db.dish_media.create({
      data: {
        dish_id: dish.id,
        media_type: 'video',
        media_path: 'test/video.mp4',
        thumbnail_path: '',
        media_processing_status: 'completed',
        thumbnail_processing_status: 'completed',
      },
    });
  };
  const show = (
    dishMediaId: string,
    userId: string,
    at = timeOn(daysAgo(1), 12),
  ) =>
    api.db.dish_media_impressions.create({
      data: { dish_media_id: dishMediaId, user_id: userId, created_at: at },
    });
  const act = (
    input: StoreActionInput,
    user = createTestUser({ isAnonymous: true }),
    id = restaurantId,
  ) =>
    api.caller({ authorization: `Bearer ${user.token}` })(
      'post',
      `/v1/restaurants/${id}/actions`,
      input,
    );
  const read = async (from = daysAgo(7), to = today) => {
    await api
      .get(MetricsRollup)
      .refresh(
        { storeId: store.storeId, restaurantId, timezone: TIME_ZONE },
        { isForced: true },
      );
    const reply = await store.owner.call<DiscoveryReport>(
      'get',
      store.path(`/analytics/discovery?from=${from}&to=${to}`),
    );
    if (reply.status !== 200) throw new Error(JSON.stringify(reply.body));
    if (reply.data.state !== 'ready') throw new Error(reply.data.state);
    return reply.data;
  };

  it('店のページと結び付いていない店舗では、数を出さない', async () => {
    const reply = await store.owner.call(
      'get',
      store.path(`/analytics/discovery?from=${daysAgo(7)}&to=${today}`),
    );
    expect(reply.data).toEqual({ state: 'not_linked' });
  });

  it('表示・完了・保存・操作を日と投稿ごとに数える。店の関係者と、同じ日の同じ人の 2 回目は入れない', async () => {
    await link();
    const post = await createPost();
    const users = Array.from({ length: 5 }, () => randomUUID());
    for (const userId of users) await show(post.id, userId);
    await show(post.id, users[0]);
    await show(post.id, store.staff.userId);
    // 深夜 1 時の表示は、前の営業日
    await show(post.id, users[0], timeOn(daysAgo(3), 25));
    await api.db.reactions.create({
      data: {
        user_id: users[0],
        target_type: 'dish_media',
        target_id: post.id,
        action_type: 'save',
        created_at: new Date(),
        created_version: 'test',
        lock_no: 0,
      },
    });
    const visitor = createTestUser({ isAnonymous: true });
    const open: StoreActionInput = {
      action: 'map_open',
      place: 'feed',
      dishMediaId: post.id,
    };
    for (let i = 0; i < 3; i++)
      expect((await act(open, visitor)).status).toBe(204);
    await act({ action: 'phone_call', place: 'store_page' }, visitor);
    await act({ action: 'page_view', place: 'store_page' }, store.owner);

    const report = await read();
    expect(report.totals).toMatchObject({
      impressions: 7,
      viewers: 6,
      saves: 1,
      mapOpens: 1,
      phoneCalls: 1,
      pageViews: 0,
    });
    expect(
      report.days.find((day) => day.date === daysAgo(1))?.impressions,
    ).toBe(6);
    expect(
      report.days.find((day) => day.date === daysAgo(3))?.impressions,
    ).toBe(1);
    expect([report.hours[12], report.hours[1]]).toEqual([6, 1]);
    expect(report.posts).toEqual([
      expect.objectContaining({
        dishMediaId: post.id,
        dishName: '試しの一皿',
        mediaType: 'video',
        thumbnailUrl: null,
        counts: expect.objectContaining({
          impressions: 7,
          mapOpens: 1,
          phoneCalls: 0,
        }),
      }),
    ]);
    expect(report.previous).toMatchObject({ impressions: 0 });
    // 数え直しても同じ
    expect((await read()).totals).toEqual(report.totals);
  });

  it('見た人が 5 人に満たない投稿は、数を伏せる', async () => {
    await link();
    const post = await createPost();
    for (let i = 0; i < 4; i++) await show(post.id, randomUUID());
    const { posts, postCount } = await read();
    expect({ counts: posts[0].counts, postCount }).toEqual({
      counts: null,
      postCount: 1,
    });
  });

  it('ほかの店の投稿を付けて送っても、店のページの操作としてだけ数える。無い店には何も残らない', async () => {
    await link();
    const mine = restaurantId;
    const foreign = await createPost();
    restaurantId = mine;
    const other = await createTestRestaurant(api, 'ほかの店');
    await act(
      { action: 'site_open', place: 'feed', dishMediaId: foreign.id },
      undefined,
      other,
    );
    const [row] = await api.db.outcome_events.findMany({
      where: { restaurant_id: other },
    });
    expect(row).toMatchObject({ kind: 'site_open', dish_media_id: null });
    expect(
      (
        await act(
          { action: 'site_open', place: 'feed' },
          undefined,
          randomUUID(),
        )
      ).status,
    ).toBe(204);
    const noLogin = await api.caller()(
      'post',
      `/v1/restaurants/${other}/actions`,
      {
        action: 'site_open',
        place: 'feed',
      },
    );
    expect(noLogin.status).toBe(401);
  });

  it('投稿から入った予約と来店を、その投稿に数える。取り消しと押し間違いの取り消しにも付いて行く', async () => {
    await link();
    const post = await createPost();
    const id = randomUUID();
    const booked = await api.caller({ 'x-forwarded-for': '192.0.2.77' })(
      'post',
      `/v1/restaurants/${store.storeId}/booking/reservations`,
      {
        id,
        startMs: store.at(18),
        partySize: 2,
        name: '山田 花子',
        phoneE164: '+817012345678',
        sourceDishMediaId: post.id,
      },
    );
    expect(booked.status).toBe(201);
    const countOf = async () => {
      const { posts } = await read();
      return posts[0] && [posts[0].reservations, posts[0].visits];
    };
    expect(await countOf()).toEqual([1, 0]);
    const act2 = async (action: 'seat' | 'undo_seat' | 'cancel') => {
      const { service_date } = await api.db.reservations.findUniqueOrThrow({
        where: { id },
      });
      const reply = await store.staff.call(
        'post',
        store.path('/mutations'),
        store.mutation(
          { type: 'reservation.action', id, action },
          { serviceDate: service_date.toISOString().slice(0, 10) },
        ),
      );
      expect(reply.data.results[0]).toMatchObject({ code: 'ok' });
    };
    await api.db.$executeRaw`
      UPDATE booking.reservations SET service_date = service_date - 7,
        start_at = start_at - interval '7 days', end_at = end_at - interval '7 days' WHERE id = ${id}::uuid`;
    await act2('seat');
    expect(await countOf()).toEqual([1, 1]);
    await act2('undo_seat');
    expect(await countOf()).toEqual([1, 0]);
    await act2('seat');
    await act2('undo_seat');
    await act2('cancel');
    expect(await countOf()).toBeUndefined();
  });

  it('毎晩の集計は、全部の店舗を数え直す', async () => {
    await link();
    const reply = await api.caller()<{ stores: number; failed: number }>(
      'post',
      '/internal/analytics/rollup',
    );
    expect(reply).toMatchObject({ status: 200, data: { failed: 0 } });
    expect(
      await api.db.daily_store_metrics.count({
        where: { restaurant_id: restaurantId },
      }),
    ).toBe(401);
  });
});
