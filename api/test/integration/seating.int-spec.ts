import { randomUUID } from 'node:crypto';
import type { DayReport, ReservationReport } from '@shared/contracts/analytics';
import type {
  ReservationHistory,
  StoreAvailability,
} from '@shared/contracts/booking';
import type { MutationsResult } from '@shared/contracts/ledger';
import type {
  SeatingDay,
  SeatingRun,
  SeatingRuns,
} from '@shared/contracts/seating';
import type { BookingChannel, MoveProposal } from '@shared/domain/availability';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import {
  LedgerClock,
  LedgerRepository,
  LedgerWriter,
  OutboxDispatcher,
} from '../../src/core/ledger';
import { readStoreDay } from '../../src/v1/business/analytics/store-day';
import { startTestApi, type TestApi } from './support/api';
import { createTestStore, DATE, type TestStore } from './support/store';

let api: TestApi;
let store: TestStore;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
beforeEach(async () => {
  store = await createTestStore(api);
});

const settle = () => api.get(OutboxDispatcher).drain();
async function send(command: LedgerCommand, by = store.staff) {
  const reply = await by.call<MutationsResult>(
    'post',
    store.path('/mutations'),
    store.mutation(command),
  );
  expect(reply.data.results[0]).toMatchObject({
    outcome: 'applied',
    reason: null,
  });
  await settle();
  return reply.data.results[0];
}
async function book(partySize = 4, extra: object = {}) {
  const command = store.newReservation({
    partySize,
    startMs: store.at(18, 0),
    ...extra,
  });
  await send(command);
  return command.id;
}
/** 提携サイトで先に決まった予約。満席でも断れないので、卓が決まらないまま入る */
async function bookFromMedia(partySize = 4) {
  const command = store.newReservation({
    partySize,
    startMs: store.at(18, 0),
    source: 'site_controller',
    details: { guestName: '佐藤' },
    externalId: randomUUID(),
  });
  const result = await api.get(LedgerWriter).write({
    storeId: store.storeId,
    serviceDate: DATE,
    mutationId: randomUUID(),
    command,
    channel: 'media',
    actor: { kind: 'media', connectionId: randomUUID(), name: '連携' },
  });
  expect(result).toMatchObject({ outcome: 'conflict', code: 'unassigned' });
  await settle();
  return command.id;
}
const readDay = async () =>
  (
    await store.staff.call<SeatingDay>(
      'get',
      store.path(`/seating/day?date=${DATE}`),
    )
  ).data;
const readRuns = async () =>
  (
    await store.staff.call<SeatingRuns>(
      'get',
      store.path(`/seating/runs?date=${DATE}`),
    )
  ).data.items;
const tablesOf = async (id: string) =>
  ((await store.readLedger()).seats[id] ?? []).map((seat) => seat.tableId);

describe('自動配席', () => {
  it('卓の決まらなかった組は、席が空くと自動で入る。だれが置いたかが残り、1 回で戻せる', async () => {
    const first = await book();
    await book();
    const late = await bookFromMedia();
    expect(await tablesOf(late)).toEqual([]);
    const full = await readDay();
    expect(full).toMatchObject({
      proposal: null,
      unplaced: [{ reservationId: late, reason: 'full' }],
      lastRun: { status: 'no_change', trigger: 'booked', unassignedCount: 1 },
    });
    const freed = await tablesOf(first);

    await send({ type: 'reservation.action', id: first, action: 'cancel' });
    expect(await tablesOf(late)).toEqual(freed);
    const [run] = await readRuns();
    expect(run).toMatchObject({
      status: 'applied',
      trigger: 'removed',
      moves: [{ reservationId: late, from: [], to: freed }],
      unassignedCount: 0,
    });
    const event = await api.db.reservation_events.findFirstOrThrow({
      where: { batch_id: run.id },
    });
    expect(event).toMatchObject({
      reservation_id: late,
      kind: 'table_assigned',
      actor_kind: 'auto_assign',
    });
    await send({ type: 'batch.undo', batchId: run.id });
    // 戻した直後に、また自動で置き直さない
    expect(await tablesOf(late)).toEqual([]);
  });

  it('置き場所を作るために動かすのは、固定していない組だけ', async () => {
    const [t1] = store.tableIds;
    const c1 = store.tableIds[2];
    // 2 名が 4 名卓に居る。カウンターへ動けば 4 名が入る
    const small = await book(2, { tableIds: [t1], lockTable: true });
    await book(4);
    const late = await bookFromMedia(4);
    expect(await tablesOf(late)).toEqual([]);
    expect(await tablesOf(small)).toEqual([t1]);

    await send({ type: 'seating.lock', reservationId: small, lock: 'none' });
    expect(await tablesOf(small)).toEqual([c1]);
    expect(await tablesOf(late)).toEqual([t1]);
  });

  it('店の人が卓を外したら、そのまま置かない。頼めば組む', async () => {
    const id = await book(2);
    await send({ type: 'seating.unassign', reservationId: id });
    expect(await tablesOf(id)).toEqual([]);
    expect(await readRuns()).toEqual([]);
    const { proposal } = await readDay();
    expect(proposal!.moves).toHaveLength(1);
    const { status, data } = await store.staff.call<SeatingRun>(
      'post',
      store.path('/seating/run'),
      { date: DATE },
    );
    expect(status).toBe(200);
    expect(data).toMatchObject({ status: 'applied', trigger: 'manual' });
    expect(await tablesOf(id)).toHaveLength(1);
    const refused = await store.viewer.call(
      'post',
      store.path('/seating/run'),
      {
        date: DATE,
      },
    );
    expect(refused.status).toBe(403);
  });

  it('自動配席を切った店では、何もしない', async () => {
    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { auto_assign_enabled: false },
    });
    const first = await book();
    await book();
    const late = await bookFromMedia();
    await send({ type: 'reservation.action', id: first, action: 'cancel' });
    expect(await tablesOf(late)).toEqual([]);
    expect(await readRuns()).toEqual([]);
  });

  // #2393 担当者が押した保存が届く前に、自動配席が同じ予約を動かす
  describe.each([
    ['すぐに届いた', 1],
    ['切れていた端末から後で届いた', 60_000],
  ])('自動配席より先に担当者が選んだ卓（保存は%s）', (_, lateMs) => {
    const press = async (chosen: 't1' | 't2') => {
      const [t1, t2, c1] = store.tableIds;
      const small = await book(2, { tableIds: [t1], lockTable: false });
      const big = await book(4);
      const seen = (await store.readLedger()).reservations[small];
      // 4 名を入れるために、2 名をカウンターへ移す
      const late = await book(4);
      expect(await tablesOf(small)).toEqual([c1]);
      const moved = await api.db.reservation_events.findFirstOrThrow({
        where: { reservation_id: small, actor_kind: 'auto_assign' },
      });
      await send({ type: 'reservation.action', id: big, action: 'cancel' });
      const reply = await store.staff.call<MutationsResult>(
        'post',
        store.path('/mutations'),
        store.mutation(
          {
            type: 'seating.assign',
            reservationId: small,
            tableIds: [{ t1, t2 }[chosen]],
            base: { lockNo: seen.lockNo, values: { tableIds: [t1] } },
          },
          { occurredMs: moved.occurred_at.getTime() - lateMs },
        ),
      );
      await settle();
      expect(await tablesOf(late)).toEqual([t1]);
      return {
        outcome: reply.data.results[0].outcome,
        tables: await tablesOf(small),
        asked: await api.db.inbox_items.count({
          where: { store_id: store.storeId, kind: 'offline_conflict' },
        }),
      };
    };

    it('空いていれば採用し、確認を求めない', async () => {
      expect(await press('t2')).toEqual({
        outcome: 'merged',
        tables: [store.tableIds[1]],
        asked: 0,
      });
    });

    it('ほかの予約が使っていれば、今の卓のまま確認を求める', async () => {
      expect(await press('t1')).toEqual({
        outcome: 'conflict',
        tables: [store.tableIds[2]],
        asked: 1,
      });
    });
  });

  it('同時に届いても、同じ組を 2 度は置かない', async () => {
    const first = await book();
    await book();
    const late = await bookFromMedia();
    await store.staff.call(
      'post',
      store.path('/mutations'),
      store.mutation({
        type: 'reservation.action',
        id: first,
        action: 'cancel',
      }),
    );
    await Promise.all(
      Array.from({ length: 4 }, () =>
        store.staff.call('post', store.path('/seating/run'), { date: DATE }),
      ),
    );
    await settle();
    expect(await tablesOf(late)).toHaveLength(1);
    const applied = (await readRuns()).filter(
      (run) => run.status === 'applied',
    );
    expect(applied).toHaveLength(1);
  });
});

describe('毎日の締め', () => {
  const freezeAt = () => store.at(16, 0) + 1_000;
  const tick = () =>
    api
      .get(LedgerClock)
      .run({ storeId: store.storeId, serviceDate: DATE }, freezeAt());
  const setMode = (mode: 'auto' | 'manual_confirm') =>
    api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { freeze_mode: mode, freeze_minutes_before_open: 60 },
    });

  it('店長の確認を待つ店: 時刻が来ると確認待ちになり、固めたあとは «確かめてから変わった所» だけが並ぶ', async () => {
    await setMode('manual_confirm');
    const seen = await book(2);
    await tick();
    expect(await readDay()).toMatchObject({
      state: 'awaiting_confirm',
      freezeMode: 'manual_confirm',
      freezeMs: store.at(16, 0),
      changes: [{ reservationId: seen, kind: 'added' }],
    });
    await send({ type: 'day.freeze' }, store.manager);
    expect(await readDay()).toMatchObject({ state: 'frozen', changes: [] });

    const added = await book(2);
    expect((await readDay()).changes).toEqual([
      expect.objectContaining({ reservationId: added, kind: 'added' }),
    ]);
    await send({ type: 'day.review' }, store.manager);
    expect((await readDay()).changes).toEqual([]);
  });

  it('自動で固める店: 時刻が来ると固まり、2 回呼んでも 1 回だけ', async () => {
    await setMode('auto');
    await book(2);
    expect([await tick(), await tick()]).toEqual([1, 0]);
    expect(await readDay()).toMatchObject({
      state: 'frozen',
      frozenMs: expect.any(Number),
    });
  });
});

const readPeriod = async () => {
  const { data } = await store.owner.call<ReservationReport>(
    'get',
    store.path(`/analytics/reservations?from=${DATE}&to=${DATE}`),
  );
  expect(data.seatingDays).toEqual([
    { date: DATE, declined: 0, moved: data.moved.groups },
  ]);
  return data;
};
it('配席の確定前に、自動で席を移して受けた予約も、移した件数に数える（#2303）', async () => {
  const [t1, t2] = store.tableIds;
  await api.db.tables.update({ where: { id: t2 }, data: { max_party: 1 } });
  const seated = await book(2, { tableIds: [t1], lockTable: false });
  await book(2, { startMs: store.at(21) });
  await book(4);
  expect(await tablesOf(seated)).not.toEqual([t1]);
  const accepted = { groups: 1, people: 4, confirmed: 0 };
  expect((await readPeriod()).moved).toMatchObject(accepted);
  // 日報は当日までの営業日だけを返すので、予約の営業日を当日に変えて確かめる
  const { today } = await readStoreDay(api.db, {
    storeId: store.storeId,
    timezone: 'Asia/Tokyo',
  });
  await api.db.reservations.updateMany({
    where: { store_id: store.storeId },
    data: { service_date: new Date(today) },
  });
  const { data } = await store.owner.call<DayReport>(
    'get',
    store.path(`/analytics/day?date=${today}`),
  );
  expect(data.moved).toEqual(accepted);
});

describe('配席の確定後に、確認して席を移す（#2302）', () => {
  /** 4 名卓は T1 だけにして、2 名の予約を置く。4 名は、2 名をカウンター席へ移さないと入らない */
  let seated: string;
  let proposal: MoveProposal;
  beforeEach(async () => {
    const [t1, t2, c1] = store.tableIds;
    await api.db.tables.update({ where: { id: t2 }, data: { max_party: 1 } });
    seated = await book(2, { tableIds: [t1], lockTable: false });
    await api
      .get(LedgerClock)
      .run({ storeId: store.storeId, serviceDate: DATE }, store.at(16) + 1_000);
    expect((await readDay()).state).toBe('frozen');
    proposal = {
      tableIds: [t1],
      moves: [
        {
          reservationId: seated,
          startMs: store.at(18),
          partySize: 2,
          from: [t1],
          to: [c1],
        },
      ],
    };
  });
  const request = (extra: object = {}) =>
    store.newReservation({ partySize: 4, startMs: store.at(18), ...extra });
  const post = async (command: LedgerCommand, extra: object = {}) => {
    const reply = await store.staff.call<MutationsResult>(
      'post',
      store.path('/mutations'),
      store.mutation(command, extra),
    );
    await settle();
    return reply.data.results[0];
  };

  it('空席の問い合わせと登録の返事が、移す予約と卓を同じ内容で示す。確認するまで何も変えない', async () => {
    const { data } = await store.staff.call<StoreAvailability>(
      'get',
      store.path(`/availability?date=${DATE}&partySize=4&minute=1080`),
    );
    const slotAt = (minute: number) =>
      data.slots.find((slot) => slot.minute === minute);
    expect(slotAt(1080)).toMatchObject({
      isAvailable: false,
      reason: 'full',
      moveProposal: proposal,
    });
    expect(slotAt(1200)).toMatchObject({
      isAvailable: true,
      moveProposal: null,
    });

    const command = request();
    expect(await post(command)).toMatchObject({
      outcome: 'rejected',
      code: 'moves_unconfirmed',
      reason: { canOverride: false, details: { moveProposal: proposal } },
    });
    expect(await tablesOf(seated)).toEqual(proposal.moves[0].from);
    const { reservations } = await store.readLedger();
    expect(reservations[command.id]).toBeUndefined();
  });

  it('確認して登録すると、移した内容が予約の履歴と、配席の変更の一覧に残る', async () => {
    const command = request({ confirmedMoves: proposal });
    expect(await post(command)).toMatchObject({ outcome: 'applied' });
    expect(await tablesOf(command.id)).toEqual(proposal.tableIds);
    expect(await tablesOf(seated)).toEqual(proposal.moves[0].to);
    const { data } = await store.staff.call<ReservationHistory>(
      'get',
      store.path(`/reservations/${seated}/events`),
    );
    expect(data.items[0]).toMatchObject({
      kind: 'table_moved',
      actor: { kind: 'member' },
    });
    expect((await readDay()).changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reservationId: seated, kind: 'moved' }),
        expect.objectContaining({ reservationId: command.id, kind: 'added' }),
      ]),
    );
  });

  it('確認している間に配席が変わったら登録せず、案を出し直す', async () => {
    await send({
      type: 'reservation.update',
      id: seated,
      changes: { startMs: store.at(18, 30) },
    });
    const stale = await post(request({ confirmedMoves: proposal }));
    const renewed = {
      ...proposal,
      moves: [{ ...proposal.moves[0], startMs: store.at(18, 30) }],
    };
    expect(stale).toMatchObject({
      outcome: 'rejected',
      code: 'moves_changed',
      reason: { details: { moveProposal: renewed, isOpen: false } },
    });
    expect(await tablesOf(seated)).toEqual(proposal.moves[0].from);
    expect(await post(request({ confirmedMoves: renewed }))).toMatchObject({
      outcome: 'applied',
    });
  });

  it('予約ページ・AI の予約には案を出さず、確認が付いていても受け付けない', async () => {
    const write = (channel: BookingChannel, extra: object = {}) =>
      api.get(LedgerWriter).write({
        storeId: store.storeId,
        serviceDate: DATE,
        mutationId: randomUUID(),
        command: request({ source: 'store_page', ...extra }),
        channel,
        actor: { kind: 'system', job: 'test' },
      });
    for (const channel of ['web', 'ai'] as const) {
      expect(await write(channel)).toMatchObject({
        outcome: 'rejected',
        code: 'full',
      });
      expect(await write(channel, { confirmedMoves: proposal })).toMatchObject({
        outcome: 'rejected',
        code: 'invalid_input',
      });
    }
    expect(await tablesOf(seated)).toEqual(proposal.moves[0].from);
  });

  it('通信が切れていて後から届いた登録では席を移さず、未配置で残す', async () => {
    const details = { guestName: '鈴木' };
    const command = request({ confirmedMoves: proposal, details });
    const late = await post(command, { occurredMs: Date.now() - 10 * 60_000 });
    expect(late).toMatchObject({ outcome: 'conflict', code: 'unassigned' });
    expect(await tablesOf(seated)).toEqual(proposal.moves[0].from);
    expect(await tablesOf(command.id)).toEqual([]);
  });

  it('店舗の端末がすべて切れている間は、案を出さない', async () => {
    const isStoreOffline = jest
      .spyOn(api.get(LedgerRepository), 'isStoreOffline')
      .mockResolvedValue(true);
    try {
      expect(await post(request())).toMatchObject({ code: 'full' });
      expect(await post(request({ confirmedMoves: proposal }))).toMatchObject({
        outcome: 'rejected',
        code: 'moves_offline',
      });
    } finally {
      isStoreOffline.mockRestore();
    }
  });

  it('席を移して受けた件数を、予約の変更の履歴から数える（#2303）', async () => {
    const report = async () => {
      const { previousGroups, ...moved } = (await readPeriod()).moved;
      expect(previousGroups).toBeNull();
      return moved;
    };
    const none = { groups: 0, people: 0, confirmed: 0 };
    expect(await report()).toEqual(none);

    // 予約を受けずに、席だけを移したものは数えない
    const assign = (tableIds: readonly string[]) =>
      send({
        type: 'seating.assign',
        reservationId: seated,
        tableIds,
        lock: false,
      });
    await assign(proposal.moves[0].to);
    await assign(proposal.moves[0].from);
    expect(await report()).toEqual(none);

    const command = request({ confirmedMoves: proposal });
    expect(await post(command)).toMatchObject({ outcome: 'applied' });
    const accepted = { groups: 1, people: 4, confirmed: 1 };
    expect(await report()).toEqual(accepted);
    // 後から取り消しになっても、席を移して受けたことは変わらない
    await send({
      type: 'reservation.action',
      id: command.id,
      action: 'cancel',
    });
    expect(await report()).toEqual(accepted);
  });

  it('登録の操作を元に戻したら、席を移して受けた件数からも外れる（#2303）', async () => {
    const movedGroups = async () => (await readPeriod()).moved.groups;
    const mutation = store.mutation(request({ confirmedMoves: proposal }));
    await store.staff.call('post', store.path('/mutations'), mutation);
    await settle();
    expect(await movedGroups()).toBe(1);
    const { mutationId: batchId } = mutation.mutations[0];
    await send({ type: 'batch.undo', batchId });
    expect(await tablesOf(seated)).toEqual(proposal.moves[0].from);
    expect(await movedGroups()).toBe(0);
  });
});
