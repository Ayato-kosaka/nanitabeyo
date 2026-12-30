import { randomUUID } from 'node:crypto';
import { cpus, loadavg } from 'node:os';
import type { GuestSlots } from '@shared/contracts/guestBooking';
import type { MutationsResult, Snapshot } from '@shared/contracts/ledger';
import type {
  ReservationList,
  StoreAvailability,
} from '@shared/contracts/booking';
import { addDays } from '@shared/domain/serviceDate';
import { LedgerRepository } from '../../src/core/ledger';
import { startTestApi, type Caller, type TestApi } from './support/api';
import { runDb } from './support/db';
import { databaseName } from './support/env';
import { createTestStore, DATE, type TestStore } from './support/store';

/** 混んだ店で «速いか・売りすぎないか・途中で落ちても元のままか» */
jest.setTimeout(120_000);
let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
afterEach(() => jest.restoreAllMocks());

let visitor = 0;
const newGuest = (): Caller => {
  visitor += 1;
  return api.caller({
    'x-forwarded-for': `198.18.${visitor >> 8}.${visitor & 255}`,
  });
};
let phone = 0;
const book = (store: TestStore, extra: object = {}, caller = newGuest()) =>
  caller('post', `/v1/restaurants/${store.storeId}/booking/reservations`, {
    id: randomUUID(),
    startMs: store.at(18),
    partySize: 2,
    name: '佐藤 一郎',
    phoneE164: `+8170${String(++phone).padStart(8, '0')}`,
    email: `guest${phone}@example.com`,
    ...extra,
  });
/** 同じ卓の時間が重なっている組の数。DB の制約を外した目で数え直す */
const overlaps = async (store: TestStore): Promise<number> => {
  const [{ count }] = await api.db.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS count FROM booking.reservation_tables x
    JOIN booking.reservation_tables y ON y.table_id = x.table_id AND y.id > x.id
      AND y.start_at < x.end_at AND x.start_at < y.end_at
    WHERE x.store_id = ${store.storeId}::uuid AND x.is_blocking AND y.is_blocking`;
  return count;
};

describe('同時に届いたとき', () => {
  it('50 人が同じ時刻を同時に取りに来ても、卓の数だけ決まり、重ならない', async () => {
    const store = await createTestStore(api, { isDemo: true, tables: 19 });
    const replies = await Promise.all(
      Array.from({ length: 50 }, () => book(store)),
    );
    const codes = replies.map((reply) =>
      reply.status === 201 ? 'ok' : reply.code,
    );
    expect(codes.filter((code) => code === 'ok')).toHaveLength(20);
    expect(codes.filter((code) => code === 'full')).toHaveLength(30);
    expect(await overlaps(store)).toBe(0);
    const held = await api.db.reservations.count({
      where: { store_id: store.storeId, status: 'hold' },
    });
    expect(held).toBe(0);
  });

  it('同じ操作が 50 回同時に届いても 1 回だけ効き、同じ返事が返る', async () => {
    const store = await createTestStore(api);
    const body = store.mutation(store.newReservation());
    const replies = await Promise.all(
      Array.from({ length: 50 }, () =>
        store.staff.call<MutationsResult>(
          'post',
          store.path('/mutations'),
          body,
        ),
      ),
    );
    const [first] = replies[0].data.results;
    expect(first).toMatchObject({ code: 'ok', seq: 1 });
    for (const reply of replies) expect(reply.data.results).toEqual([first]);
    const where = { store_id: store.storeId };
    expect(await api.db.reservations.count({ where })).toBe(1);
    expect(await api.db.change_log.count({ where })).toBe(1);
  });
});

describe('途中で落ちたとき', () => {
  /** 台帳に触った跡。書きかけが残っていないことを見る */
  const traces = async ({ storeId }: TestStore) => {
    const where = { store_id: storeId };
    return Promise.all([
      api.db.reservations.count({ where }),
      api.db.reservation_tables.count({ where }),
      api.db.reservation_events.count({ where }),
      api.db.change_log.count({ where }),
      api.db.client_mutations.count({ where }),
      api.db.outbox.count({ where }),
    ]);
  };
  const send = (store: TestStore, body: object) =>
    store.staff.call<MutationsResult>('post', store.path('/mutations'), body);

  it.each(['applyPatch', 'writeEvents', 'writeChangeLog'] as const)(
    '%s のあとで落ちても何も残らず、同じ操作を送り直すと 1 件だけできる',
    async (step) => {
      const store = await createTestStore(api);
      const ledger = api.get(LedgerRepository);
      const original = ledger[step].bind(ledger) as (
        ...args: unknown[]
      ) => Promise<never>;
      const spy = jest
        .spyOn(ledger, step)
        .mockImplementation(async (...args: unknown[]) => {
          const result: unknown = await original(...args);
          // 前の試験のあと始末が、裏で同じものを呼ぶことがある
          if (args[1] === store.storeId) throw new Error('途中で落ちた');
          return result as never;
        });
      const body = store.mutation(store.newReservation());
      expect((await send(store, body)).status).toBe(500);
      expect(await traces(store)).toEqual([0, 0, 0, 0, 0, 0]);
      spy.mockRestore();
      const { data } = await send(store, body);
      expect(data.results[0]).toMatchObject({ code: 'ok', seq: 1 });
      expect((await traces(store)).slice(0, 5)).toEqual([1, 1, 1, 1, 1]);
    },
  );

  it('待っている間に DB が処理を打ち切っても、書きかけは残らない', async () => {
    const store = await createTestStore(api);
    const body = store.mutation(store.newReservation());
    let sending: ReturnType<typeof send> | undefined;
    await api.db.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT 1 FROM booking.store_sync WHERE store_id = ${store.storeId}::uuid FOR UPDATE`;
      sending = send(store, body);
      for (let i = 0; i < 40; i++) {
        const cut = await tx.$executeRaw`
          SELECT pg_cancel_backend(pid) FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND pid <> pg_backend_pid()`;
        if (cut > 0) return;
        await new Promise((done) => setTimeout(done, 25));
      }
      throw new Error('待っている接続が見つからない');
    });
    expect((await sending!).status).toBeGreaterThanOrEqual(500);
    expect(await traces(store)).toEqual([0, 0, 0, 0, 0, 0]);
    expect((await send(store, body)).data.results[0].code).toBe('ok');
  });
});

describe('1 日 300 件・100 卓の店', () => {
  /** 上限は、ほかの処理が動いていない台での値。混んでいる台では、順番を待つ分だけ広げる */
  const roomFor = (limitMs: number) =>
    limitMs * Math.max(process.env.CI ? 2 : 1, loadavg()[0] / cpus().length);
  const p95 = (times: readonly number[]) =>
    [...times].sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1];
  /** 95% の遅さと、1 回あたりに API が使った CPU の時間（台の混み具合に左右されない） */
  const report: Record<string, { p95: number; cpu: number }> = {};
  const measure = async (
    name: string,
    count: number,
    work: (index: number) => Promise<unknown>,
  ) => {
    const times: number[] = [];
    const cpuBefore = process.cpuUsage();
    for (let i = 0; i < count; i++) {
      const startedAt = performance.now();
      await work(i);
      times.push(performance.now() - startedAt);
    }
    const { user, system } = process.cpuUsage(cpuBefore);
    const cpu = Math.round((user + system) / 1000 / count);
    report[name] = { p95: Math.round(p95(times)), cpu };
    return p95(times);
  };

  /** 昼 150 件・夜の 1 回転めの 100 件は、先に入れておく */
  const BOOKED = 250;
  let store: TestStore;
  let created = BOOKED;
  const create = async (index: number) => {
    const command = store.newReservation({
      startMs: store.at(19, 30 + (index % 5) * 15),
      details: { guestName: `客${index}` },
    });
    const { data } = await store.staff.call<MutationsResult>(
      'post',
      store.path('/mutations'),
      store.mutation(command),
    );
    if (data.results[0].code === 'ok') created += 1;
  };

  beforeAll(async () => {
    store = await createTestStore(api, { isDemo: true, tables: 99 });
    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { default_duration_minutes: 90 },
    });
    await api.db.service_periods.create({
      data: {
        store_id: store.storeId,
        name: 'ランチ',
        days_of_week: [0, 1, 2, 3, 4, 5, 6],
        start_minute: 660,
        last_entry_minute: 840,
        end_minute: 960,
      },
    });
    await fillPast();
  }, 300_000);
  /** 開店から 1 年たった店。過ぎた日の予約が 11 万件あっても、今日の台帳が遅くならないこと */
  const fillPast = async () => {
    await api.db.$executeRaw`
      INSERT INTO booking.reservations
        (store_id, code, status, party_size, start_at, end_at, service_date, source, is_unassigned, guest_name,
         guest_phone_e164, cancelled_by, confirmed_at, created_at)
      SELECT ${store.storeId}::uuid, 'P' || day || '-' || n,
        CASE WHEN day = 0 THEN 'confirmed' WHEN n % 25 = 0 THEN 'cancelled' WHEN n % 25 = 1 THEN 'no_show' ELSE 'left' END,
        2, start_at, start_at + interval '90 minutes', ${DATE}::text::date - day, 'store_page', day > 0 AND n % 25 < 2,
        '客' || n, '+8160' || lpad(((day * 300 + n) % 20000)::text, 8, '0'),
        CASE WHEN day > 0 AND n % 25 = 0 THEN 'guest' END, start_at - interval '5 days', start_at - interval '5 days'
      FROM generate_series(0, 372) AS day, generate_series(0, 299) AS n,
        LATERAL (SELECT (${DATE}::text::date - day
          + CASE n / 100 WHEN 0 THEN time '11:00' WHEN 1 THEN time '17:00' ELSE time '13:30' END
          + (n % 5) * interval '15 minutes') AT TIME ZONE 'Asia/Tokyo' AS start_at) AS slot
      WHERE day >= 8 OR (day = 0 AND n < ${BOOKED}::int)`;
    // 本番では DB が自分で数え直す。しないと、表が空のころの読み方のまま、外部キーの確認が全件を読む
    runDb('analyze', databaseName());
    await api.db.$executeRaw`
      INSERT INTO booking.reservation_tables (reservation_id, store_id, table_id, start_at, end_at)
      SELECT x.id, x.store_id, (${store.tableIds}::uuid[])[split_part(x.code, '-', 2)::int % 100 + 1], x.start_at, x.end_at
      FROM booking.reservations x WHERE x.store_id = ${store.storeId}::uuid AND x.status IN ('left', 'confirmed')`;
    runDb('analyze', databaseName());
  };
  afterAll(() => console.info(JSON.stringify({ created, report })));

  it('作成は 95% が 300 ミリ秒以内', async () => {
    const slowest = await measure('店の作成', 50, (i) => create(BOOKED + i));
    expect(created).toBe(300);
    expect(slowest).toBeLessThan(roomFor(300));
    const guest = await measure('客の仮押さえ', 30, (i) =>
      newGuest()('post', `/v1/restaurants/${store.storeId}/booking/holds`, {
        id: randomUUID(),
        startMs: store.at(20, (i % 4) * 15),
        partySize: 2,
      }),
    );
    expect(guest).toBeLessThan(roomFor(300));
    const booked: number[] = [];
    const whole = await measure('客の予約（1 回で確定まで）', 20, async (i) => {
      const reply = await book(store, { startMs: store.at(20, (i % 4) * 15) });
      booked.push(reply.status);
    });
    expect(new Set(booked)).toEqual(new Set([201]));
    expect(whole).toBeLessThan(roomFor(300));
  });

  it('一覧・1 日ぶんの台帳・空きは 95% が 200 ミリ秒以内', async () => {
    const get = (suffix: string) => store.staff.call('get', store.path(suffix));
    const list = await store.staff.call<ReservationList>(
      'get',
      store.path(`/reservations?from=${DATE}&to=${DATE}&limit=100`),
    );
    expect(list.data.items).toHaveLength(100);
    const limits: [string, () => Promise<unknown>][] = [
      ['一覧', () => get(`/reservations?from=${DATE}&to=${DATE}&limit=100`)],
      [
        '一覧（名前で探す）',
        () =>
          get(
            `/reservations?from=${DATE}&to=${DATE}&q=${encodeURIComponent('客12')}`,
          ),
      ],
      [
        '1 日ぶんの台帳',
        () =>
          store.staff.call<Snapshot>(
            'get',
            store.path(`/snapshot?date=${DATE}`),
          ),
      ],
      ['続き', () => get('/changes?since=20')],
      ['来店の実績', () => get(`/reservations/attendance?date=${DATE}`)],
      [
        '客の空き（1 日）',
        () =>
          newGuest()<GuestSlots>(
            'get',
            `/v1/restaurants/${store.storeId}/booking/slots?date=${DATE}&partySize=2`,
          ),
      ],
    ];
    const slow: string[] = [];
    for (const [name, work] of limits) {
      if ((await measure(name, 20, work)) >= roomFor(200)) slow.push(name);
    }
    await measure('客の暦（1 か月）', 10, () =>
      newGuest()(
        'get',
        `/v1/restaurants/${store.storeId}/booking/calendar?from=${DATE}&to=${addDays(DATE, 30)}&partySize=2`,
      ),
    );
    expect(slow).toEqual([]);
  });

  it('店舗の画面の空席は、配席の確定の前も後も、95% が 300 ミリ秒以内（#2298・#2302）', async () => {
    const slotsFor = async (partySize: number) => {
      const { status, data } = await store.staff.call<StoreAvailability>(
        'get',
        store.path(`/availability?date=${DATE}&partySize=${partySize}`),
      );
      expect(status).toBe(200);
      return data.slots;
    };
    const work = (index: number) => slotsFor([2, 3, 4, 6][index % 4]);
    const before = await measure('店の空き（確定前）', 20, work);
    const frozen = await store.manager.call<MutationsResult>(
      'post',
      store.path('/mutations'),
      store.mutation({ type: 'day.freeze' }),
    );
    expect(frozen.data.results[0].code).toBe('ok');
    // 確定の後は、満席の時刻ごとに、席の移動の案も探す
    const after = await measure('店の空き（確定後）', 20, work);
    expect(Math.max(before, after)).toBeLessThan(roomFor(300));
  });
});
