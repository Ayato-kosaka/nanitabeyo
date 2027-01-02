import { randomUUID } from 'node:crypto';
import type {
  GuestBookingPage,
  GuestCreateResult,
  GuestReservation,
  GuestSlots,
} from '@shared/contracts/guestBooking';
import type { StoreAvailability } from '@shared/contracts/booking';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import { japaneseHolidayName } from '@shared/domain/holidays';
import { addDays, dayOfWeek } from '@shared/domain/serviceDate';
import { LedgerClock, OutboxDispatcher } from '../../src/core/ledger';
import { startTestApi, type Caller, type TestApi } from './support/api';
import {
  createTestRestaurant,
  createTestStore,
  DATE,
  type TestStore,
} from './support/store';

/**
 * 店の決まり（コース・一斉スタート・上限・祝日・貸切・承認制・系列店・件数）を、
 * 設定 → 客が見る空き → 客の予約 → 店の台帳、と端から端まで通す。
 */
let api: TestApi;
let store: TestStore;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());

let visitor = 0;
/** 客ごとに別の相手にする（回数の上限を、テストどうしで食い合わないように） */
const newGuest = (): Caller => {
  visitor += 1;
  return api.caller({
    'x-forwarded-for': `192.0.${100 + (visitor >> 8)}.${visitor & 255}`,
  });
};
beforeEach(async () => {
  store = await createTestStore(api, { isDemo: true, tables: 4 });
});
const at = (suffix: string, key: string = store.storeId) =>
  `/v1/restaurants/${key}/booking${suffix}`;
const settings = (data: object) =>
  api.db.store_settings.update({ where: { store_id: store.storeId }, data });
const course = async (data: object = {}) =>
  (
    await api.db.courses.create({
      data: {
        store_id: store.storeId,
        name: '季節のコース',
        price_amount: 6000,
        ...data,
      },
    })
  ).id;
/** その日より後の、いちばん近い祝日 */
const nextHoliday = (from: string) => {
  let date = addDays(from, 1);
  while (japaneseHolidayName(date) === null) date = addDays(date, 1);
  return date;
};
let phone = 0;
const contact = () => ({
  name: '佐藤 一郎',
  phoneE164: `+8180${String(++phone).padStart(8, '0')}`,
  email: `guest${phone}@example.com`,
});
const book = (extra: object = {}, caller = newGuest(), key?: string) =>
  caller<GuestCreateResult>('post', at('/reservations', key), {
    id: randomUUID(),
    startMs: store.at(18),
    partySize: 2,
    ...contact(),
    ...extra,
  });
const codeOf = async (extra: object = {}) => {
  const reply = await book(extra);
  return reply.status === 201 ? 'ok' : reply.code;
};
const slots = async (query = 'partySize=2', date = DATE) =>
  (await newGuest()<GuestSlots>('get', at(`/slots?date=${date}&${query}`)))
    .data;
const openMinutes = async (query?: string, date?: string) =>
  (await slots(query, date)).slots.flatMap((slot) =>
    slot.isAvailable ? [slot.minute] : [],
  );
const staffDo = async (command: LedgerCommand) =>
  (
    await store.staff.call(
      'post',
      store.path('/mutations'),
      store.mutation(command),
    )
  ).data.results[0];
/** 時刻を決めて積まれた知らせも、いま送る */
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await api.db.outbox.updateMany({
      where: { store_id: store.storeId, status: 'pending' },
      data: { next_attempt_at: new Date() },
    });
    if ((await api.get(OutboxDispatcher).drain()) === 0) return;
  }
};
const rowOf = (id: string) =>
  api.db.reservations.findUniqueOrThrow({
    where: { id },
    include: { reservation_courses: true, reservation_tables: true },
  });

describe('コース', () => {
  it('滞在の長さと料金がコースで決まり、そのコースを売る席に座る', async () => {
    const seatType = await api.db.seat_types.create({
      data: { store_id: store.storeId, name: '個室' },
    });
    await api.db.tables.update({
      where: { id: store.tableIds[3] },
      data: { seat_type_id: seatType.id },
    });
    const courseId = await course({
      duration_minutes: 150,
      seat_type_ids: [seatType.id],
      min_party: 2,
    });
    const page = await newGuest()<GuestBookingPage>('get', at('/page'));
    expect(page.data.courses).toMatchObject([
      { id: courseId, durationMinutes: 150, priceAmount: 6000, minParty: 2 },
    ]);
    const courses = [{ courseId, quantity: 2 }];
    const { data } = await book({ courses });
    const row = await rowOf(data.id);
    expect(row.end_at.getTime()).toBe(store.at(20, 30));
    expect(row.reservation_tables.map((t) => t.table_id)).toEqual([
      store.tableIds[3],
    ]);
    expect(row.reservation_courses).toMatchObject([
      { name: '季節のコース', quantity: 2, unit_amount: 6000n },
    ]);
    // 値上げしても、もう受けた予約の料金は変わらない
    await api.db.courses.update({
      where: { id: courseId },
      data: { price_amount: 9000 },
    });
    const mine = await newGuest()<GuestReservation>(
      'get',
      `/v1/booking/${data.token}`,
    );
    expect(mine.data.courses[0].unitAmount).toBe(6000);
    // 個室は 1 つ。ほかの席が空いていても、このコースは満席
    expect(await codeOf({ courses })).toBe('full');
    expect(await codeOf()).toBe('ok');
  });

  it('人数・曜日・期間・時間帯・締切の外では受けず、暦と時刻の一覧にも出さない', async () => {
    const other = (dayOfWeek(DATE) + 1) % 7;
    const cases: [object, string][] = [
      [{ min_party: 3 }, 'course_unavailable'],
      [{ days_of_week: [other] }, 'course_unavailable'],
      [{ available_from: new Date(addDays(DATE, 1)) }, 'course_unavailable'],
      [{ service_period_ids: [randomUUID()] }, 'course_unavailable'],
      [{ cutoff_days: 30, cutoff_minute: 21 * 60 }, 'course_cutoff'],
      [{ lead_minutes: 30 * 24 * 60 }, 'too_late'],
      [{ is_web_visible: false }, 'course_unavailable'],
    ];
    for (const [data, reason] of cases) {
      const courseId = await course(data);
      const refused = await codeOf({ courses: [{ courseId, quantity: 2 }] });
      expect([data, refused]).toEqual([data, reason]);
      expect(await openMinutes(`partySize=2&courseId=${courseId}`)).toEqual([]);
    }
  });

  it('1 日の数を超えて売らない（同時に来ても）。取り消すと、その分だけまた売れる', async () => {
    const courseId = await course({ daily_limit: 5 });
    const courses = [{ courseId, quantity: 2 }];
    const replies = await Promise.all(
      [17, 17, 19, 19, 21].map((hour) =>
        book({ courses, startMs: store.at(hour) }),
      ),
    );
    const booked = replies.filter((reply) => reply.status === 201);
    expect(booked).toHaveLength(2);
    const refused = replies.filter((reply) => reply.status !== 201);
    expect(refused.map((reply) => reply.code)).toEqual(
      Array(3).fill('course_sold_out'),
    );
    const cancel = await newGuest()(
      'post',
      `/v1/booking/${booked[0].data.token}/cancel`,
      { shownFeeMinor: 0 },
    );
    expect(cancel.status).toBe(200);
    expect(await codeOf({ courses })).toBe('ok');
    // 店の人は、確かめたうえで超えられる
    const over = store.newReservation({ courses, details: {} });
    expect(await staffDo(over)).toMatchObject({
      code: 'course_sold_out',
      reason: { canOverride: true },
    });
    expect(await staffDo({ ...over, override: '店長が確認' })).toMatchObject({
      code: 'ok',
    });
  });
});

describe('時刻と人数の決まり', () => {
  it('一斉スタートの店は、決めた時刻だけを売る', async () => {
    await api.db.service_periods.update({
      where: { id: store.servicePeriodId },
      data: { start_minutes: [17 * 60 + 30, 20 * 60] },
    });
    expect(await openMinutes()).toEqual([1050, 1200]);
    expect(await codeOf({ startMs: store.at(18) })).toBe('outside_hours');
    expect(await codeOf({ startMs: store.at(20) })).toBe('ok');
    // 店の人は、電話の客を途中の時刻でも受けられる
    const phoneCall = store.newReservation({ details: {} });
    expect(await staffDo(phoneCall)).toMatchObject({ code: 'ok' });
  });

  it('同じ時刻に来る組と人数の上限。客には «満席» と見せ、隣の時刻は売る', async () => {
    await settings({ arrival_max_groups: 2, arrival_max_covers: 5 });
    const replies = await Promise.all(
      Array.from({ length: 5 }, () => codeOf({ partySize: 2 })),
    );
    expect(replies.filter((code) => code === 'ok')).toHaveLength(2);
    expect(new Set(replies)).toEqual(new Set(['ok', 'full']));
    const at18 = (await slots()).slots.find((slot) => slot.minute === 1080);
    expect(at18).toMatchObject({ isAvailable: false, reason: 'full' });
    expect(await codeOf({ startMs: store.at(18, 15) })).toBe('ok');
    // 組の数は足りても、人数で止まる
    expect(await codeOf({ startMs: store.at(20, 15), partySize: 4 })).toBe(
      'ok',
    );
    expect(await codeOf({ startMs: store.at(20, 15), partySize: 2 })).toBe(
      'full',
    );
  });

  it('同時に店内にいる人数の上限は、時間が重なる組だけを数える', async () => {
    await settings({ concurrent_max_covers: 6 });
    expect(await codeOf({ startMs: store.at(17), partySize: 4 })).toBe('ok');
    expect(await codeOf({ startMs: store.at(18), partySize: 3 })).toBe('full');
    expect(await codeOf({ startMs: store.at(18), partySize: 2 })).toBe('ok');
    // 17 時の組は 19 時に帰る。18 時の 2 名とだけ重なる
    expect(await codeOf({ startMs: store.at(19), partySize: 4 })).toBe('ok');
    expect(await codeOf({ startMs: store.at(19), partySize: 1 })).toBe('full');
    expect(await codeOf({ startMs: store.at(20), partySize: 2 })).toBe('ok');
  });

  it('祝日の扱い: ふだんの曜日・日曜・休み', async () => {
    // 祝日は法律の規則から計算する（shared/domain/holidays.ts）ので、実際の祝日を使う。
    // 決まった日数だけ先の日にすると、その日が祝日の日にだけ通る試験になる
    const holiday = nextHoliday(DATE);
    // 6 月など、次の祝日が受付の範囲（既定 60 日）より先になる時期がある
    await settings({ web_max_days_ahead: 365 });
    // ディナーは平日と土曜だけ、日曜はランチだけの店
    await api.db.service_periods.update({
      where: { id: store.servicePeriodId },
      data: { days_of_week: [1, 2, 3, 4, 5, 6] },
    });
    await api.db.service_periods.create({
      data: {
        store_id: store.storeId,
        name: '日曜ランチ',
        days_of_week: [0],
        start_minute: 720,
        last_entry_minute: 780,
        end_minute: 900,
      },
    });
    const isSunday = dayOfWeek(holiday) === 0;
    const first = async () => (await openMinutes(undefined, holiday))[0];
    expect(await first()).toBe(isSunday ? 720 : 1020);
    await settings({ holiday_rule: 'as_sunday' });
    expect(await first()).toBe(720);
    await settings({ holiday_rule: 'closed' });
    expect(await slots(undefined, holiday)).toMatchObject({
      slots: [],
      dayReason: 'closed_day',
    });
    const lunch = { startMs: store.at(12, 0, holiday) };
    expect(await codeOf(lunch)).toBe('closed_day');
    // その日のために入れた特別営業は、«祝日は休み» より強い
    await api.db.calendar_overrides.create({
      data: {
        store_id: store.storeId,
        service_date: new Date(holiday),
        kind: 'special_hours',
        start_minute: 600,
        end_minute: 900,
      },
    });
    expect(await codeOf(lunch)).toBe('ok');
  });
});

describe('貸切', () => {
  const hire = (extra: object = {}) =>
    store.newReservation({
      partySize: 10,
      isPrivateHire: true,
      details: { guestName: '貸切の会' },
      ...extra,
    });

  it('貸切を受けると、重なる時間は客にも店にも空きが無くなる。取り消すと戻る', async () => {
    const before = await openMinutes();
    const command = hire();
    expect(await staffDo(command)).toMatchObject({ code: 'ok' });
    const row = await rowOf(command.id);
    expect(row.reservation_tables).toHaveLength(store.tableIds.length);
    // 18:00〜20:00 が貸切。前の組は 16:00 までに入らないと重なるので、残るのは 20:00 から
    expect(await openMinutes()).toEqual(before.filter((m) => m >= 1200));
    expect(await codeOf({ startMs: store.at(19) })).toBe('full');
    expect(await codeOf({ startMs: store.at(20) })).toBe('ok');
    const { data } = await store.staff.call<StoreAvailability>(
      'get',
      store.path(`/availability?date=${DATE}&partySize=2&minute=1080`),
    );
    const wanted = data.slots.find((slot) => slot.minute === 1080);
    expect(wanted).toMatchObject({
      isAvailable: false,
      reason: 'private_hire',
    });
    await staffDo({
      type: 'reservation.action',
      id: command.id,
      action: 'cancel',
    });
    expect(await codeOf({ startMs: store.at(18) })).toBe('ok');
  });

  it('ほかの組がいる時間には貸切を入れない。確かめれば入れられる', async () => {
    expect(await codeOf({ startMs: store.at(19) })).toBe('ok');
    const command = hire();
    expect(await staffDo(command)).toMatchObject({
      code: 'private_hire_conflict',
      reason: { canOverride: true },
    });
    expect(
      await staffDo({ ...command, override: '先の組は移動で合意' }),
    ).toMatchObject({ code: 'ok' });
  });
});

describe('店が見てから確定する店', () => {
  beforeEach(() =>
    settings({ web_confirm_mode: 'request', request_expire_hours: 24 }),
  );
  const status = async (token: string) =>
    (await newGuest()<GuestReservation>('get', `/v1/booking/${token}`)).data
      .status;
  const act = (id: string, action: 'confirm' | 'decline', extra = {}) =>
    staffDo({ type: 'reservation.action', id, action, ...extra });

  it('申し込みは席を押さえて店の返事を待つ。受ける・断るが客に届く', async () => {
    const [first, second] = [(await book()).data, (await book()).data];
    expect([first.status, second.status]).toEqual(['requested', 'requested']);
    const inbox = await api.db.inbox_items.findMany({
      where: { store_id: store.storeId, status: 'open' },
    });
    expect(inbox.map((item) => item.reservation_id).sort()).toEqual(
      [first.id, second.id].sort(),
    );
    await settle();
    expect(await act(first.id, 'confirm')).toMatchObject({ code: 'ok' });
    expect(
      await act(second.id, 'decline', { cancelReason: '人手が足りないため' }),
    ).toMatchObject({ code: 'ok' });
    expect(await status(first.token)).toBe('confirmed');
    expect(await status(second.token)).toBe('cancelled');
    const left = await api.db.inbox_items.count({
      where: { store_id: store.storeId, status: 'open' },
    });
    expect(left).toBe(0);
    // 申し込みの受付と、返事の 2 通が客へ出る（続けて動かしても 1 通にまとめるため、少し後に送る決まり）
    await settle();
    const kindsOf = async (id: string) =>
      (
        await api.db.messages.findMany({
          where: { reservation_id: id },
          orderBy: { created_at: 'asc' },
          select: { kind: true },
        })
      ).map((message) => message.kind);
    expect(await kindsOf(first.id)).toEqual(['requested', 'confirmed']);
    expect(await kindsOf(second.id)).toEqual(['requested', 'request_declined']);
  });

  it('返事の期限が過ぎると、席を返す。あとから «受ける» は通らない', async () => {
    const all = await Promise.all(
      Array.from({ length: 4 }, () => book({ partySize: 4 })),
    );
    expect(all.map((reply) => reply.status)).toEqual(Array(4).fill(201));
    expect(await codeOf({ partySize: 4 })).toBe('full');
    await api.get(LedgerClock).runAll(Date.now() + 25 * 3600_000);
    const [{ data }] = all;
    expect(await status(data.token)).toBe('cancelled');
    expect(await act(data.id, 'confirm')).not.toMatchObject({ code: 'ok' });
    expect(await codeOf({ partySize: 4 })).toBe('ok');
  });

  it('店が電話で受けた予約は、返事待ちにならない', async () => {
    const command = store.newReservation({ details: {} });
    await staffDo(command);
    expect((await rowOf(command.id)).status).toBe('confirmed');
  });
});

describe('系列店と、予約の数', () => {
  const verified = async (created: TestStore) => {
    const restaurantId = await createTestRestaurant(api, 'テスト食堂');
    await api.db.stores.update({
      where: { id: created.storeId },
      data: {
        restaurant_id: restaurantId,
        verification_status: 'verified',
        verified_at: new Date(),
      },
    });
    return restaurantId;
  };

  it('満席の店から、同じ事業者の店へ案内し、どこから回ってきたかが残る', async () => {
    store = await createTestStore(api, { tables: 1 });
    const key = await verified(store);
    const sister = await createTestStore(api);
    const sisterKey = await verified(sister);
    await api.db.stores.update({
      where: { id: sister.storeId },
      data: { organization_id: store.organizationId },
    });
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
    const party = { partySize: 4 };
    expect((await book(party, newGuest(), key)).status).toBe(201);
    const refused = await book(party, newGuest(), key);
    expect(refused.code).toBe('full');
    const [offer] = refused.body.details.alternatives.stores;
    expect(offer).toEqual({
      key: sisterKey,
      name: 'テスト食堂',
      startMs: store.at(18),
      minute: 1080,
    });
    const moved = await book(
      { ...party, referredFromStoreId: store.storeId },
      newGuest(),
      offer.key,
    );
    expect(await rowOf(moved.data.id)).toMatchObject({
      store_id: sister.storeId,
      referred_from_store_id: store.storeId,
    });
    // 知らない店の名前を付けても、残さない
    const stranger = await createTestStore(api);
    const other = await book(
      {
        ...party,
        startMs: store.at(20, 15),
        referredFromStoreId: stranger.storeId,
      },
      newGuest(),
      sisterKey,
    );
    expect((await rowOf(other.data.id)).referred_from_store_id).toBeNull();
  });

  it('同時に送っても、仮押さえは 1 人 5 つまで・同じ電話の予約は 5 件まで', async () => {
    store = await createTestStore(api, { isDemo: true, tables: 20 });
    const guest = newGuest();
    const holds = await Promise.all(
      Array.from({ length: 9 }, () =>
        guest('post', at('/holds'), {
          id: randomUUID(),
          startMs: store.at(18),
          partySize: 2,
        }),
      ),
    );
    expect(holds.filter((reply) => reply.status === 201)).toHaveLength(5);
    const same = contact();
    const booked = await Promise.all(
      Array.from({ length: 9 }, () => book(same)),
    );
    expect(booked.filter((reply) => reply.status === 201)).toHaveLength(5);
    const where = { store_id: store.storeId, guest_phone_e164: same.phoneE164 };
    expect(
      await api.db.reservations.count({
        where: { ...where, status: { in: ['hold', 'confirmed'] } },
      }),
    ).toBe(5);
  });
});
