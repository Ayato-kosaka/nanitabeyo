import { randomUUID } from 'node:crypto';
import type {
  DayReport,
  DiscoveryReport,
  ReservationReport,
  StoreActionInput,
  WeekReport,
} from '@shared/contracts/analytics';
import { FACT_METRICS, totalFacts } from '@shared/domain/analytics';
import { addDays, dayOfWeek, toInstant } from '@shared/domain/serviceDate';
import { MetricsRollup } from '../../src/v1/business/analytics/metrics-rollup.service';
import { readStoreDay } from '../../src/v1/business/analytics/store-day';
import { startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  addPastReservation,
  type PastReservation,
} from './support/past-reservation';
import { changeDish, newDish } from './support/menu';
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
  source = 'store_page',
) =>
  api.db.declined_requests.create({
    data: {
      store_id: store.storeId,
      service_date: new Date(date),
      start_minute: hour === null ? null : hour * 60,
      party_size: 3,
      source,
      reason,
      recovered_reservation_id: recoveredBy,
    },
  });
const read = async <T>(path: string, call = store.owner.call): Promise<T> => {
  const reply = await call<T>('get', store.path(`/analytics/${path}`));
  if (reply.status !== 200) throw new Error(JSON.stringify(reply.body));
  return reply.data;
};
const week = (query = '', call = store.owner.call) =>
  read<WeekReport>(`week?${query}`, call);
const bookings = (from: string, to: string, query = '') =>
  read<ReservationReport>(`reservations?from=${from}&to=${to}&${query}`);
const dayOf = (query = '', call = store.owner.call) =>
  read<DayReport>(`day?${query}`, call);
/** 内訳を «見出し: 来店人数» にする */
const peopleOf = (rows: ReservationReport['breakdowns']['source']) =>
  Object.fromEntries(rows.map(({ key, current }) => [key, current.people]));
const close = (date: string) =>
  api.db.calendar_overrides.create({
    data: {
      store_id: store.storeId,
      service_date: new Date(date),
      kind: 'closed',
      created_by: store.owner.userId,
    },
  });
const hideSales = () =>
  api.db.role_permission_overrides.create({
    data: {
      organization_id: store.organizationId,
      role: 'manager',
      permission: 'analytics:read_sales',
      allowed: false,
      updated_by: store.owner.userId,
    },
  });

describe('今週のまとめ', () => {
  it('始めたばかりの店舗では 0 と «まだ比べられない» を分け、権限の無い人には見せない', async () => {
    const report = await week();
    expect(report).toMatchObject({
      from: daysAgo(7),
      to: daysAgo(1),
      recordedFrom: null,
      comparableFrom: null,
      compare: { from: daysAgo(14), to: daysAgo(8) },
      previous: null,
      currency: null,
      channels: [],
      dishes: null,
      actions: [],
    });
    expect(report.days).toHaveLength(7);
    expect(totalFacts(report.days)).toMatchObject({ people: 0, declined: 0 });
    expect(report.upcoming).toHaveLength(7);
    expect(report.upcoming[0]).toEqual({
      date: today,
      isClosed: false,
      groups: 0,
      people: 0,
      usualPeople: null,
    });
    const { status } = await store.staff.call(
      'get',
      store.path('/analytics/week'),
    );
    expect(status).toBe(403);
    for (const query of [`to=${today}`, 'compare=previous_month']) {
      const reply = await store.owner.call(
        'get',
        store.path(`/analytics/week?${query}`),
      );
      expect(reply.status).toBe(400);
    }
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
      currency: 'JPY',
      hidden: [],
    });
    const current = totalFacts(report.days);
    expect(current).toMatchObject({
      people: 8,
      groups: 2,
      // 飛び込みは予約数に入れず、来なかった割合の分母にも入れない
      requested: 3,
      cancelled: 1,
      noShow: 1,
      noShowBase: 2,
      sales: 30000,
      billedPeople: 8,
    });
    expect(FACT_METRICS.booked(current)).toBe(2);
    expect(totalFacts(report.previous!)).toMatchObject({
      people: 6,
      sales: 8000,
      billedPeople: 4,
    });
    expect(report.days[0]).toMatchObject({
      date: daysAgo(7),
      isClosed: false,
      people: 3,
      sales: 9000,
    });
    expect(report.previous![0]).toMatchObject({ date: daysAgo(14), people: 4 });
    // 経路ごとの人数は、来店した人数。キャンセルと無断キャンセルを入れない
    expect(
      report.channels.map(({ key, current, previous }) => [
        key,
        current.people,
        previous?.people,
      ]),
    ).toEqual([
      ['phone', 3, 6],
      ['walk_in', 5, 0],
    ]);
    // 1 週前へ戻ると、それより前の記録が無いので比べない
    const before = await week(`to=${daysAgo(8)}`);
    expect(before).toMatchObject({
      isLatest: false,
      previous: null,
      comparableFrom: today,
      actions: [],
    });
    expect(totalFacts(before.days).people).toBe(6);
  });

  it('比べる相手は選べる。前年の同じ曜日と、比較しない', async () => {
    await past(daysAgo(371));
    await past(daysAgo(365), { people: 6 });
    await past(daysAgo(1), { people: 3 });
    const lastYear = await week('compare=last_year');
    expect(lastYear.compare).toEqual({ from: daysAgo(371), to: daysAgo(365) });
    expect(lastYear.previous!.at(-1)).toMatchObject({ people: 6 });
    expect(await week('compare=none')).toMatchObject({
      compare: null,
      previous: null,
    });
  });

  it('売上は、権限の無い役割には出さず、出していないことを伝える', async () => {
    await past(daysAgo(1), { bill: 5000 });
    await hideSales();
    const { days, channels, currency, hidden } = await week(
      '',
      store.manager.call,
    );
    expect(hidden).toEqual(['sales']);
    expect(currency).toBeNull();
    for (const { sales, billedPeople } of [
      ...days,
      ...channels.map(({ current }) => current),
    ]) {
      expect([sales, billedPeople]).toEqual([null, null]);
    }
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
    const report = await week();
    expect(report.upcoming[3]).toEqual({
      date: target,
      isClosed: false,
      groups: 1,
      people: 4,
      usualPeople: 12,
    });
    expect(report.actions).toContainEqual({
      kind: 'fill_day',
      date: target,
      people: 4,
      usualPeople: 12,
      hasCoupon: false,
    });
    // 休業日の予約が少ないことを、集客の対象にしない
    await close(target);
    await api.db.reservations.deleteMany({
      where: { store_id: store.storeId, service_date: new Date(target) },
    });
    const closed = await week();
    expect(closed.upcoming[3]).toMatchObject({ isClosed: true, people: 0 });
    expect(closed.actions.map(({ kind }) => kind)).not.toContain('fill_day');
  });

  it('満席で断った数だけを数え、条件を満たす対応をすべて返す', async () => {
    const date = daysAgo(2);
    await declined(date, 19);
    await declined(date, 19, 'arrival_limit');
    await declined(daysAgo(4), 20);
    await declined(date, 3, 'outside_hours');
    await declined(daysAgo(9), 19);
    await past(daysAgo(20));
    for (let i = 0; i < 2; i++) await past(date, { status: 'no_show' });
    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { waitlist_enabled: false },
    });
    const report = await week();
    expect(totalFacts(report.days).declined).toBe(3);
    expect(totalFacts(report.previous!).declined).toBe(1);
    expect(report.actions).toEqual([
      { kind: 'open_waitlist', groups: 3 },
      {
        kind: 'add_seats',
        groups: 3,
        dayOfWeek: dayOfWeek(date),
        hour: 19,
        peakGroups: 2,
      },
      { kind: 'reduce_no_show', groups: 2, base: 2 },
    ]);
    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { web_enabled: false, waitlist_enabled: true },
    });
    expect((await week()).actions.map(({ kind }) => kind)).toEqual([
      'reopen_web',
      'add_seats',
      'reduce_no_show',
    ]);
  });
});

describe('日報', () => {
  const empty = (hour: number) => ({ hour, groups: 0, people: 0 });

  it('記録のない日は 0 と空で返し、未来の日と権限のない人は断る', async () => {
    expect(await dayOf()).toMatchObject({
      date: today,
      today,
      isOver: false,
      facts: { people: 0, requested: 0, isClosed: false },
      compareDate: daysAgo(7),
      previous: null,
      previousOpenDate: daysAgo(1),
      nextOpenDate: null,
      hours: [],
      courses: [],
      stay: null,
      notes: [],
      unsettled: { groups: 0, people: 0 },
      next: { date: addDays(today, 1), groups: 0, firstMinute: null },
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
      data: { reservation_id: visit, name: '季節のコース', quantity: 4 },
    });
    const report = await dayOf(`date=${date}`);
    expect(report).toMatchObject({
      isOver: true,
      facts: {
        people: 6,
        groups: 2,
        requested: 4,
        cancelled: 1,
        noShow: 1,
        sales: 20000,
        billedPeople: 4,
        declined: 1,
      },
      compareDate: daysAgo(8),
      previous: { people: 3, groups: 1, sales: 6000 },
      currency: 'JPY',
      nextOpenDate: today,
      hours: [
        { key: '18', current: { groups: 1, people: 4, sales: 20000 } },
        { key: '25', current: { groups: 1, people: 2, sales: 0 } },
      ],
      courses: [{ name: '季節のコース', quantity: 4, groups: 1 }],
      declined: { groups: 1, people: 3, others: 1 },
      unsettled: { groups: 1, people: 5 },
      next: {
        groups: 1,
        people: 6,
        largeGroups: 1,
        newGuestGroups: 0,
        firstMinute: 26 * 60,
        // 予約の無い営業時間も 0 名として並ぶ
        hours: [
          ...[17, 18, 19, 20, 21].map(empty),
          { hour: 26, groups: 1, people: 6 },
        ],
      },
    });
    // 前週の 18 時台は、この日の 18 時台と並べて比べられる
    expect(report.hours[0].previous).toMatchObject({ people: 3 });
    const same = await bookings(date, date, 'compare=previous');
    expect(report.facts).toEqual(same.days[0]);
    expect(report.stay).toEqual(same.stay);
    for (const [mine, key] of [
      [report.hours, 'hour'],
      [report.channels, 'source'],
      [report.guests, 'guest'],
    ] as const) {
      const rows = (list: typeof mine) =>
        list
          .filter(({ current }) => current.requested + current.groups > 0)
          .map(({ key: name, current }) => [name, current]);
      expect(rows(mine)).toEqual(rows(same.breakdowns[key]));
    }
  });

  it('休業日を飛ばした翌営業日の、多い人数・新規の予約と、連絡事項の記入時刻', async () => {
    const guest = async (data: object = {}) =>
      (
        await api.db.guests.create({
          data: {
            organization_id: store.organizationId,
            name: '見本',
            ...data,
          },
        })
      ).id;
    const [regular, newcomer] = [await guest(), await guest()];
    await past(daysAgo(20), { guestId: regular });
    await close(today);
    const next = addDays(today, 1);
    const ahead = { status: 'confirmed', lead: 9 } as const;
    await past(next, { ...ahead, hour: 19, people: 5, guestId: newcomer });
    await past(next, { ...ahead, hour: 17, people: 2, guestId: regular });
    await past(next, { ...ahead, hour: 19, people: 3 });
    const createdAt = timeOn(daysAgo(1), 21);
    await api.db.handover_notes.create({
      data: {
        store_id: store.storeId,
        service_date: new Date(daysAgo(1)),
        body: '見本の申し送り',
        author_name: 'ホール責任者',
        created_at: createdAt,
      },
    });
    const report = await dayOf(`date=${daysAgo(1)}&compare=none`);
    expect(report).toMatchObject({
      compareDate: null,
      previous: null,
      nextOpenDate: null,
      next: {
        date: next,
        groups: 3,
        people: 10,
        largeGroups: 1,
        newGuestGroups: 1,
        firstMinute: 17 * 60,
        hours: [
          { hour: 17, groups: 1, people: 2 },
          empty(18),
          { hour: 19, groups: 2, people: 8 },
          empty(20),
          empty(21),
        ],
      },
      notes: [{ authorName: 'ホール責任者', createdMs: createdAt.getTime() }],
    });
  });
});

describe('予約の分析', () => {
  it('予約数と来店人数を定義どおりに数え、内訳の合計が指標と一致する', async () => {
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
    await past(daysAgo(4), { source: 'import', people: 3 });
    // 店舗が受けなかったもの・消したもの・期間の外は入らない
    await past(daysAgo(3), { status: 'cancelled', confirmed: false });
    await past(daysAgo(3), { status: 'deleted' });
    await past(daysAgo(8));
    const report = await bookings(from, to);
    const total = totalFacts(report.days);
    expect(total).toMatchObject({
      people: 16,
      groups: 4,
      requested: 5,
      cancelled: 1,
      noShow: 1,
      noShowBase: 4,
      sales: 50000,
      billedPeople: 10,
    });
    expect({
      booked: FACT_METRICS.booked(total),
      cancelRate: FACT_METRICS.cancelRate(total),
      noShowRate: FACT_METRICS.noShowRate(total),
      spend: FACT_METRICS.spend(total),
    }).toEqual({ booked: 4, cancelRate: 20, noShowRate: 25, spend: 5000 });
    expect(report.previous).toBeNull();
    const { breakdowns } = report;
    expect(peopleOf(breakdowns.source)).toEqual({
      import: 3,
      phone: 10,
      store_page: 2,
      walk_in: 1,
    });
    expect(peopleOf(breakdowns.party_size)).toEqual({
      1: 1,
      2: 2,
      3: 3,
      8: 10,
    });
    expect(peopleOf(breakdowns.hour)).toEqual({ 18: 15, 21: 1 });
    // 飛び込みは当日。取り込んだ予約は、いつ予約したか分からない
    expect(peopleOf(breakdowns.lead_time)).toEqual({
      one_to_three: 0,
      over_thirty: 10,
      same_day: 3,
      unknown: 3,
    });
    // どの切り口でも、合計は指標と同じになる
    for (const rows of Object.values(breakdowns)) {
      const sumOf = (
        pick: (counts: (typeof rows)[number]['current']) => number,
      ) => rows.reduce((sum, { current }) => sum + pick(current), 0);
      expect(sumOf((row) => row.people)).toBe(total.people);
      expect(sumOf((row) => row.requested)).toBe(total.requested);
      expect(sumOf((row) => row.cancelled)).toBe(total.cancelled);
      expect(sumOf((row) => row.noShow)).toBe(total.noShow);
      expect(sumOf((row) => row.sales ?? 0)).toBe(total.sales);
    }
    expect(report.stay).toEqual({ averageMinutes: 90, groups: 4 });
    expect(report.openDays).toEqual([1, 1, 1, 1, 1, 1, 1]);
    // 最後の入店（21 時）まで。閉店の 23 時までは並べない
    expect(report.openHours[0]).toEqual([17, 18, 19, 20, 21]);
    expect(report.slots).toContainEqual({
      dayOfWeek: dayOfWeek(daysAgo(2)),
      hour: 21,
      groups: 1,
      people: 1,
    });
    // 席は T1・T2・C1 の 10 席、営業は 17〜23 時の 6 時間
    expect(report.days.find(({ date }) => date === daysAgo(2))).toMatchObject({
      usedSeatMinutes: 11 * 90,
      openSeatMinutes: 10 * 360,
    });
  });

  it('前の期間と、日ごと・内訳ごとに比べる。経路で絞り込むと、お断りも同じ経路だけになる', async () => {
    const [from, to] = [daysAgo(7), daysAgo(1)];
    await past(daysAgo(14), { source: 'phone', people: 4 });
    await past(daysAgo(9), { source: 'phone', people: 2, status: 'cancelled' });
    await past(daysAgo(2), { source: 'phone', people: 6 });
    await past(daysAgo(2), { source: 'store_page', people: 3 });
    await declined(daysAgo(2), 19);
    await declined(daysAgo(9), 19, 'no_table_for_party', null, 'phone');
    const report = await bookings(from, to);
    expect(report.compare).toEqual({ from: daysAgo(14), to: daysAgo(8) });
    expect(report.previous!.map(({ people }) => people)).toEqual([
      4, 0, 0, 0, 0, 0, 0,
    ]);
    expect(report.breakdowns.source).toMatchObject([
      {
        key: 'phone',
        current: { people: 6 },
        previous: { people: 4, requested: 2, cancelled: 1 },
      },
      { key: 'store_page', current: { people: 3 }, previous: { people: 0 } },
    ]);
    expect(report.declined).toMatchObject({
      groups: 1,
      reasons: [
        { reason: 'full', groups: 1, previousGroups: 0 },
        { reason: 'no_table_for_party', groups: 0, previousGroups: 1 },
      ],
    });
    const phone = await bookings(from, to, 'source=phone');
    expect(totalFacts(phone.days)).toMatchObject({ people: 6, declined: 0 });
    expect(totalFacts(phone.previous!)).toMatchObject({
      people: 4,
      declined: 1,
    });
    expect(phone.breakdowns.source).toHaveLength(1);
    expect(await bookings(from, to, 'compare=none')).toMatchObject({
      compare: null,
      previous: null,
      declined: { reasons: [{ previousGroups: null }] },
    });
  });

  it('営業時間帯で絞り込む。同じ名前の時間帯はまとめ、客席の稼働もその時間帯だけで数える', async () => {
    const { storeId } = store;
    const [dinner] = await api.db.service_periods.findMany({
      where: { store_id: storeId },
    });
    const lunch = { store_id: storeId, name: 'ランチ', last_entry_minute: 780 };
    await api.db.service_periods.createMany({
      data: [
        {
          ...lunch,
          days_of_week: [1, 2, 3, 4, 5],
          start_minute: 690,
          end_minute: 840,
        },
        { ...lunch, days_of_week: [0, 6], start_minute: 660, end_minute: 900 },
      ],
    });
    const date = daysAgo(2);
    await past(date, { people: 2, hour: 12 });
    await past(date, { people: 5, hour: 18 });
    await declined(date, 12);
    await declined(date, 19);
    await declined(date, null);
    const all = await bookings(daysAgo(7), daysAgo(1));
    expect(all.periods).toMatchObject([
      { name: 'ランチ', startMinute: 660, endMinute: 900 },
      { id: dinner.id, name: dinner.name, startMinute: 1020, endMinute: 1380 },
    ]);
    expect(totalFacts(all.days)).toMatchObject({ people: 7, declined: 3 });
    const noon = await bookings(
      daysAgo(7),
      daysAgo(1),
      `period=${all.periods[0].id}`,
    );
    expect(totalFacts(noon.days)).toMatchObject({ people: 2, declined: 1 });
    const isWeekend = [0, 6].includes(dayOfWeek(date));
    expect(noon.days.find((row) => row.date === date)).toMatchObject({
      usedSeatMinutes: 2 * 90,
      openSeatMinutes: 10 * (isWeekend ? 240 : 150),
    });
    expect(noon.openHours[dayOfWeek(date)]).toEqual([11, 12, 13]);
    // 台帳を使い始める前の日は、営業日にも客席の稼働にも数えない
    expect(noon.openDays[dayOfWeek(daysAgo(3))]).toBe(0);
    expect(noon.days.find((row) => row.date === daysAgo(3))).toMatchObject({
      openSeatMinutes: 0,
    });
    const unknown = await store.owner.call(
      'get',
      store.path(
        `/analytics/reservations?from=${daysAgo(7)}&to=${daysAgo(1)}&period=${randomUUID()}`,
      ),
    );
    expect(unknown.status).toBe(400);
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
          data: { organization_id: store.organizationId, name: '客', ...data },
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
    // 来店していない予約も、それまでに来店があったかで分ける
    await past(daysAgo(1), { guestId: newcomer, status: 'cancelled' });
    await past(daysAgo(3), { guestId: await guest(), status: 'cancelled' });
    const { breakdowns } = await bookings(daysAgo(7), daysAgo(1));
    expect(
      breakdowns.guest.map(({ key, current }) => [
        key,
        current.groups,
        current.cancelled,
      ]),
    ).toEqual([
      ['first', 1, 1],
      ['repeat', 3, 1],
      ['unknown', 1, 0],
    ]);
  });

  it('断った理由と時刻。臨時休業の日は «0» と区別し、営業日に数えない', async () => {
    await declined(daysAgo(2), 19);
    await declined(daysAgo(2), null, 'no_table_for_party');
    await declined(daysAgo(2), 9, 'outside_hours');
    await close(daysAgo(3));
    const report = await bookings(daysAgo(7), daysAgo(1));
    expect(report.declined).toEqual({
      groups: 2,
      people: 6,
      recovered: 0,
      previousGroups: null,
      reasons: [
        { reason: 'full', groups: 1, previousGroups: null },
        { reason: 'no_table_for_party', groups: 1, previousGroups: null },
      ],
      slots: [
        { dayOfWeek: dayOfWeek(daysAgo(2)), hour: 19, groups: 1, people: 3 },
      ],
    });
    expect(report.openDays[dayOfWeek(daysAgo(3))]).toBe(0);
    expect(
      report.days.filter(({ isClosed }) => isClosed).map(({ date }) => date),
    ).toEqual([daysAgo(3)]);
    // 休業日でも、来店の記録があれば営業した日として出す
    await past(daysAgo(3), { people: 2 });
    const opened = await bookings(daysAgo(7), daysAgo(1));
    expect(opened.days.some(({ isClosed }) => isClosed)).toBe(false);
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
    expect(
      (await week()).days.reduce((total, day) => total + day.declined, 0),
    ).toBe(counts.groups);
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
      days.push(await dayOf(`date=${back(ago)}`));
    }
    expect([report.from, report.to]).toEqual([back(7), back(1)]);
    expect(totalFacts(period.days)).toMatchObject({
      people: 14,
      groups: 4,
      requested: 4,
      cancelled: 1,
      noShow: 1,
      sales: 21000,
    });
    expect(
      period.breakdowns.guest.map(({ key, current }) => [key, current.groups]),
    ).toEqual([
      ['first', 1],
      ['repeat', 1],
      ['unknown', 2],
    ]);
    expect(report.days).toEqual(period.days);
    expect(report.channels).toEqual(period.breakdowns.source);
    expect(days.map(({ facts }) => facts)).toEqual(period.days);
    expect(days.map(({ facts }) => facts.people)).toEqual([
      2, 0, 0, 9, 0, 0, 3,
    ]);
    // 深夜 1 時の来店は、前の営業日の 25 時
    expect(peopleOf(days[3].hours)).toMatchObject({ 23: 4, 25: 5 });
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
  const createPost = async (dishName = '試しの一皿') => {
    const category = `test-${randomUUID().slice(0, 8)}`;
    await api.db.$executeRaw`
      INSERT INTO dish_categories (id, label_en, labels, image_url, tags)
      VALUES (${category}, 'Test', ${JSON.stringify({ ja: dishName })}::jsonb, '', '{}')`;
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
  const readPosts = async (from = daysAgo(7), to = today, query = '') => {
    await api
      .get(MetricsRollup)
      .refresh(
        { storeId: store.storeId, restaurantId, timezone: TIME_ZONE },
        { isForced: true },
      );
    const report = await read<DiscoveryReport>(
      `discovery?from=${from}&to=${to}&${query}`,
    );
    if (report.state !== 'ready') throw new Error(report.state);
    return report;
  };
  type Counts = Extract<DiscoveryReport, { state: 'ready' }>['days'][number];
  const totalOf = (
    days: readonly Counts[],
    key: Exclude<keyof Counts, 'date'>,
  ) => days.reduce((total, day) => total + day[key], 0);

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

    const report = await readPosts();
    expect(
      (
        [
          'impressions',
          'viewers',
          'saves',
          'mapOpens',
          'phoneCalls',
          'pageViews',
        ] as const
      ).map((key) => totalOf(report.days, key)),
    ).toEqual([7, 6, 1, 1, 1, 0]);
    // 記録の無い日も 0 の行を返す
    expect(report.days).toHaveLength(8);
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
    expect(report.compare).toEqual({ from: daysAgo(15), to: daysAgo(8) });
    expect(totalOf(report.previous!, 'impressions')).toBe(0);
    // 数え直しても同じ
    expect((await readPosts()).days).toEqual(report.days);
  });

  it('料理に付けた写真・投稿は、その料理の名前で示す。同じ種類の料理を区別でき、削除した料理の名前も残る', async () => {
    await link();
    const plain = await createPost('唐揚げ');
    const categoryOf = async ({ dish_id: id }: { dish_id: string }) =>
      (await api.db.dishes.findUniqueOrThrow({ where: { id } })).category_id;
    const dishCategoryId = await categoryOf(plain);
    const media = async () => {
      const { dish_id, media_type, media_path, thumbnail_path } = plain;
      const data = { dish_id, media_type, media_path, thumbnail_path };
      return api.db.dish_media.create({
        data: {
          ...data,
          media_processing_status: 'completed',
          thumbnail_processing_status: 'completed',
        },
      });
    };
    const attach = (menuItemId: string, dishMediaId: string) =>
      api.db.restaurant_menu_item_media.create({
        data: {
          menu_item_id: menuItemId,
          dish_media_id: dishMediaId,
          kind: 'store_post',
          linked_by: randomUUID(),
        },
      });
    const [zangi, set, copied, other] = [
      await newDish(store, { name: 'ザンギ', dishCategoryId }),
      await newDish(store, { name: '唐揚げ定食', dishCategoryId }),
      await newDish(store, { name: '唐揚げ定食（大盛り）', dishCategoryId }),
      // 投稿とは種類が異なる料理の名前は使わない
      await newDish(store, {
        name: '別の料理',
        dishCategoryId: await categoryOf(await createPost('焼き鳥')),
      }),
    ];
    const [first, second] = [await media(), await media()];
    await attach(zangi.id, first.id);
    for (const { id } of [set, copied, other]) await attach(id, second.id);
    for (const { id } of [plain, first, second]) await show(id, randomUUID());

    const names = async () => {
      const { posts } = await readPosts();
      const nameOf = new Map(
        posts.map(({ dishMediaId, dishName }) => [dishMediaId, dishName]),
      );
      return [plain, first, second].map(({ id }) => nameOf.get(id));
    };
    expect(await names()).toEqual([
      '唐揚げ',
      'ザンギ',
      '唐揚げ定食、唐揚げ定食（大盛り）',
    ]);
    for (const { id } of [zangi, copied])
      expect((await changeDish(store, id, { isDeleted: true })).status).toBe(
        200,
      );
    expect(await names()).toEqual(['唐揚げ', 'ザンギ', '唐揚げ定食']);
    const week = await read<WeekReport>('week');
    expect(week.dishes?.map(({ dishName }) => dishName).toSorted()).toEqual([
      'ザンギ',
      '唐揚げ',
      '唐揚げ定食',
    ]);
  });

  it('日ごとの集計に、集計した日の料理カテゴリーを記録する。料理の種類を変えた後に数え直しても、過去の料理名は変わらない (番号 49・117・261)', async () => {
    await link();
    const [ramen, udon, soba] = [
      await createPost('ラーメン'),
      await createPost('うどん'),
      await createPost('そば'),
    ];
    const recorded = () => api.db.$queryRaw<object[]>`
      SELECT met.date::text AS date, cat.labels->>'ja' AS dish, met.impressions
      FROM ads.daily_metrics met LEFT JOIN dish_categories cat ON cat.id = met.dish_category_id
      WHERE met.restaurant_id = ${restaurantId}::uuid ORDER BY met.date`;
    const changeTo = (dishId: string) =>
      api.db.dish_media.update({
        where: { id: ramen.id },
        data: { dish_id: dishId },
      });
    for (let i = 0; i < 3; i += 1)
      await show(ramen.id, randomUUID(), timeOn(daysAgo(3), 12));
    await readPosts();
    await changeTo(udon.dish_id);
    // 変更の後の日と、変更の前の日に後から届いた記録
    await show(ramen.id, randomUUID(), timeOn(daysAgo(1), 12));
    await show(ramen.id, randomUUID(), timeOn(daysAgo(3), 13));
    const report = await readPosts();
    const before = { date: daysAgo(3), dish: 'ラーメン', impressions: 4 };
    const after = { date: daysAgo(1), dish: 'うどん', impressions: 1 };
    expect(await recorded()).toEqual([before, after]);
    expect(report.posts.map(({ dishName }) => dishName)).toEqual(['うどん']);
    const past = await readPosts(daysAgo(7), daysAgo(2));
    expect(past.posts.map(({ dishName }) => dishName)).toEqual(['ラーメン']);

    // 制限: 最初の集計の前に種類を変えると、その日は変更の後の料理になる
    await show(ramen.id, randomUUID(), timeOn(daysAgo(2), 12));
    await changeTo(soba.dish_id);
    await readPosts();
    expect(await recorded()).toEqual([
      before,
      { date: daysAgo(2), dish: 'そば', impressions: 1 },
      after,
    ]);
    // 記録が無くなった日の行は残さない
    await api.db.dish_media_impressions.deleteMany({
      where: { dish_media_id: ramen.id, created_at: timeOn(daysAgo(1), 12) },
    });
    await readPosts();
    expect(await recorded()).toHaveLength(2);
  });

  it('見た人が 5 人に満たない投稿は、数を伏せて末尾に置く。並べ替えの条件は選べる', async () => {
    await link();
    const [few, many, some] = [
      await createPost(),
      await createPost(),
      await createPost(),
    ];
    // 同じ人が何度も見て表示が多くても、見た人が 5 人に満たなければ伏せる
    const viewer = randomUUID();
    for (let i = 0; i < 9; i++) await show(few.id, viewer);
    for (let i = 0; i < 7; i++) await show(many.id, randomUUID());
    for (let i = 0; i < 5; i++) await show(some.id, randomUUID());
    await api.db.dish_media_views.create({
      data: {
        dish_media_id: some.id,
        user_id: randomUUID(),
        started_at: timeOn(daysAgo(1), 12),
        watch_ms: 9000,
        is_completed: true,
        is_skipped: false,
        rewatch_count: 0,
      },
    });
    const { posts, postCount } = await readPosts();
    expect(posts.map(({ dishMediaId }) => dishMediaId)).toEqual([
      many.id,
      some.id,
      few.id,
    ]);
    expect([posts[2].counts, postCount]).toEqual([null, 3]);
    const byRate = await readPosts(undefined, undefined, 'sort=completes');
    expect(byRate.posts[0].dishMediaId).toBe(some.id);
    // 週間レポートの料理も、同じ順番と同じ伏せ方になる
    const { dishes } = await week();
    expect(
      dishes!.map(({ dishMediaId, impressions }) => [dishMediaId, impressions]),
    ).toEqual([
      [many.id, 7],
      [some.id, 5],
      [few.id, null],
    ]);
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
        email: 'hanako@example.com',
        sourceDishMediaId: post.id,
      },
    );
    expect(booked.status).toBe(201);
    const countOf = async () => {
      const { posts } = await readPosts();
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
