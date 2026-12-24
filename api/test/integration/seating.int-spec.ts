import { randomUUID } from 'node:crypto';
import type { MutationsResult } from '@shared/contracts/ledger';
import type {
  SeatingDay,
  SeatingRun,
  SeatingRuns,
} from '@shared/contracts/seating';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import {
  LedgerClock,
  LedgerWriter,
  OutboxDispatcher,
} from '../../src/core/ledger';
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
