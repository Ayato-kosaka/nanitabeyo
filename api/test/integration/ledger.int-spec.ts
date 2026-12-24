import { randomUUID } from 'node:crypto';
import type { ChangesPage, MutationsResult } from '@shared/contracts/ledger';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import { createDemoLedger } from '@shared/domain/ledger/demo';
import { applyChange } from '@shared/domain/ledger/patch';
import { LedgerRepository, LedgerWriter } from '../../src/core/ledger';
import { BusinessTransaction } from '../../src/core/business';
import { startTestApi, type Caller, type TestApi } from './support/api';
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

async function send(
  call: Caller,
  command: LedgerCommand,
  extra?: Parameters<TestStore['mutation']>[1],
) {
  const reply = await call<MutationsResult>(
    'post',
    store.path('/mutations'),
    store.mutation(command, extra),
  );
  expect(reply.status).toBe(200);
  return reply.data.results[0];
}

describe('操作 1 件の書き込み', () => {
  it('予約が入り、履歴・番号・鍵の記録がそろう', async () => {
    const command = store.newReservation();
    const result = await send(store.staff.call, command);
    expect(result).toMatchObject({
      outcome: 'applied',
      code: 'ok',
      reason: null,
      seq: 1,
    });

    const state = await store.readLedger();
    expect(state.reservations[command.id]).toMatchObject({
      status: 'confirmed',
      serviceDate: DATE,
      partySize: 2,
      guestName: '山田 花子',
      guestPhoneE164: '+819000000000',
      createdByKind: 'member',
      createdById: store.staff.memberId,
      confirmedMs: expect.any(Number),
    });
    expect(state.seats[command.id]).toHaveLength(1);

    const events = await api.db.reservation_events.findMany({
      // 顧客への結び付けは、書いたあとに別の操作として続く
      where: { reservation_id: command.id, actor_kind: { not: 'system' } },
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: 'created',
      actor_kind: 'member',
      actor_name: 'staffの人',
      batch_id: result.mutationId,
    });
  });

  it('同じ鍵を同時に 5 回・後からもう 1 回送っても 1 回だけ効き、返事は同じ', async () => {
    const mutationId = randomUUID();
    // 連絡先の無い予約は、顧客に結び付かない（ここで数える操作が 1 つになる）
    const command = store.newReservation({ details: {} });
    const replies = await Promise.all(
      Array.from({ length: 5 }, () =>
        send(store.staff.call, command, { mutationId, occurredMs: 1 }),
      ),
    );
    replies.push(
      await send(store.staff.call, command, { mutationId, occurredMs: 1 }),
    );
    for (const reply of replies) expect(reply).toEqual(replies[0]);
    const where = { store_id: store.storeId };
    expect(await api.db.reservations.count({ where })).toBe(1);
    expect(await api.db.reservation_events.count({ where })).toBe(1);
    expect((await store.readLedger()).seq).toBe(1);
  });

  it('同じ鍵で中身が違う操作は断り、前の結果は変わらない', async () => {
    const mutationId = randomUUID();
    await send(store.staff.call, store.newReservation(), { mutationId });
    const reused = await send(store.staff.call, store.newReservation(), {
      mutationId,
    });
    expect(reused).toMatchObject({ outcome: 'rejected', code: 'id_reused' });
    expect(Object.keys((await store.readLedger()).reservations)).toHaveLength(
      1,
    );
  });

  it('断った操作は何も書かず、理由を返す。同じ鍵の 2 回目も同じ理由', async () => {
    const mutationId = randomUUID();
    const command = {
      type: 'reservation.action',
      id: randomUUID(),
      action: 'seat',
    } as const;
    const first = await send(store.staff.call, command, { mutationId });
    expect(first).toMatchObject({
      outcome: 'rejected',
      code: 'not_found',
      seq: null,
    });
    expect(await send(store.staff.call, command, { mutationId })).toEqual(
      first,
    );
    expect((await store.readLedger()).seq).toBe(0);
  });

  it('途中で落ちたら、行も番号も鍵の記録も残らない', async () => {
    const repository = api.get(LedgerRepository);
    const spy = jest
      .spyOn(repository, 'writeChangeLog')
      .mockRejectedValueOnce(new Error('落ちた'));
    const command = store.newReservation();
    const mutationId = randomUUID();
    const reply = await store.staff.call(
      'post',
      store.path('/mutations'),
      store.mutation(command, { mutationId }),
    );
    expect(reply.status).toBe(500);
    expect(reply.body.message).not.toContain('落ちた');
    spy.mockRestore();
    const where = { store_id: store.storeId };
    expect(await api.db.reservations.count({ where })).toBe(0);
    expect(await api.db.client_mutations.count({ where })).toBe(0);
    expect(await send(store.staff.call, command, { mutationId })).toMatchObject(
      {
        outcome: 'applied',
        seq: 1,
      },
    );
  });
});

describe('同時に押されたとき', () => {
  /** 別々の客が、同じ時刻へ同時に 20 件申し込む */
  const rush = (partySize: number) =>
    Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        api.get(LedgerWriter).write({
          storeId: store.storeId,
          mutationId: randomUUID(),
          serviceDate: DATE,
          channel: 'web',
          actor: { kind: 'guest', userId: null },
          command: store.newReservation({
            source: 'store_page',
            partySize,
            details: {
              guestName: `客 ${index}`,
              guestPhoneE164: `+81900000${1000 + index}`,
            },
          }),
        }),
      ),
    );
  const countOf = (results: Awaited<ReturnType<typeof rush>>, code: string) =>
    results.filter((result) => result.code === code).length;

  it('ネットの予約が同時に 20 件来ても、卓の数より多くは入らない', async () => {
    // 4 名が入るのは T1・T2 の 2 卓だけ
    const results = await rush(4);
    expect([countOf(results, 'ok'), countOf(results, 'full')]).toEqual([2, 18]);
    const state = await store.readLedger();
    const used = Object.values(state.seats).flat();
    expect(used).toHaveLength(2);
    expect(new Set(used.map((seat) => seat.tableId)).size).toBe(2);
  });

  it('同じ時刻に入れてよい組数の上限も、同時に来ても超えない', async () => {
    store = await createTestStore(api, { tables: 12 });
    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { arrival_max_groups: 5 },
    });
    const results = await rush(2);
    expect(countOf(results, 'ok')).toBe(5);
    expect(results.filter((result) => result.seq !== null)).toHaveLength(5);
    expect(
      await api.db.reservations.count({ where: { store_id: store.storeId } }),
    ).toBe(5);
  });

  it('同時に 20 件書いても、番号に抜けと重なりが無い', async () => {
    const pause = (untilMs: number): LedgerCommand => ({
      type: 'reception.pause',
      untilMs,
    });
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        send(store.staff.call, pause(Date.now() + (index + 1) * 60_000)),
      ),
    );
    const log = await api.db.change_log.findMany({
      where: { store_id: store.storeId },
      orderBy: { seq: 'asc' },
      select: { seq: true },
    });
    expect(log.map((row) => Number(row.seq))).toEqual(
      Array.from({ length: 20 }, (_, index) => index + 1),
    );
  });
});

describe('卓', () => {
  const book = async (hour: number, tableId: string) => {
    const command = store.newReservation({
      startMs: store.at(hour),
      tableIds: [tableId],
    });
    expect(await send(store.staff.call, command)).toMatchObject({
      outcome: 'applied',
    });
    return command.id;
  };

  it('2 組の卓を入れ替えられる（途中で必ず一度重なる）', async () => {
    const [t1, t2] = store.tableIds;
    const a = await book(18, t1);
    const b = await book(18, t2);
    const result = await send(store.staff.call, {
      type: 'seating.swap',
      reservationIds: [a, b],
    });
    expect(result.outcome).toBe('applied');
    const { seats } = await store.readLedger();
    expect(seats[a].map((seat) => seat.tableId)).toEqual([t2]);
    expect(seats[b].map((seat) => seat.tableId)).toEqual([t1]);
  });

  it('台帳を通らずに埋められた卓には入れない（DB が最後に断る）', async () => {
    const [t1] = store.tableIds;
    const other = await book(18, t1);
    const command = store.newReservation({ tableIds: [t1] });
    const repository = api.get(LedgerRepository);
    const load = repository.loadState.bind(repository);
    // 判定には見えていないのに、DB には行がある状態
    const spy = jest
      .spyOn(repository, 'loadState')
      .mockImplementationOnce(async (...args) => {
        const state = await load(...args);
        return { ...state, reservations: {}, seats: {} };
      });
    const result = await send(store.staff.call, command);
    spy.mockRestore();
    expect(result).toMatchObject({
      outcome: 'rejected',
      code: 'table_occupied',
    });
    const state = await store.readLedger();
    expect(Object.keys(state.reservations)).toEqual([other]);
    expect(state.seq).toBe(1);
  });

  it('別の日へ動かした予約が、元の日から消えて新しい日に出る。元に戻すと帰ってくる', async () => {
    const id = await book(18, store.tableIds[0]);
    const nextDay = new Date(Date.parse(DATE) + 86_400_000)
      .toISOString()
      .slice(0, 10);
    const moved = await send(
      store.staff.call,
      {
        type: 'reservation.update',
        id,
        changes: { startMs: store.at(19, 0, nextDay) },
      },
      { serviceDate: nextDay },
    );
    expect(moved.outcome).toBe('applied');
    expect((await store.readLedger()).reservations[id]).toBeUndefined();
    const there = await store.readLedger(nextDay);
    expect(there.reservations[id].startMs).toBe(store.at(19, 0, nextDay));
    expect(there.seats[id]).toHaveLength(1);

    const undone = await send(store.staff.call, {
      type: 'batch.undo',
      batchId: moved.mutationId,
    });
    expect(undone).toMatchObject({ outcome: 'applied' });
    expect((await store.readLedger()).reservations[id].startMs).toBe(
      store.at(18),
    );
    expect((await store.readLedger(nextDay)).reservations[id]).toBeUndefined();
  });

  it('予約でない操作（席のブロック）も元に戻せる', async () => {
    const id = randomUUID();
    const added = await send(store.staff.call, {
      type: 'block.add',
      blocks: [
        {
          id,
          tableId: store.tableIds[0],
          startMs: store.at(17),
          endMs: store.at(19),
        },
      ],
      reason: '修理',
    });
    expect((await store.readLedger()).blocks[id].reason).toBe('修理');
    await send(store.staff.call, {
      type: 'batch.undo',
      batchId: added.mutationId,
    });
    expect((await store.readLedger()).blocks[id]).toBeUndefined();
  });
});

describe('続きを取る', () => {
  const changes = async (since: number) => {
    const reply = await store.staff.call<ChangesPage>(
      'get',
      store.path(`/changes?since=${since}`),
    );
    expect(reply.status).toBe(200);
    return reply.data;
  };

  it('前の写しに続きを当てると、いまの 1 日ぶんと同じになる', async () => {
    const first = store.newReservation();
    await send(store.staff.call, first);
    let copy = await store.readLedger();

    await send(store.staff.call, {
      type: 'reservation.action',
      id: first.id,
      action: 'cancel',
      cancelledBy: 'guest',
    });
    await send(store.staff.call, store.newReservation({ partySize: 4 }));
    await send(store.staff.call, {
      type: 'block.add',
      blocks: [
        {
          id: randomUUID(),
          tableId: store.tableIds[2],
          startMs: store.at(17),
          endMs: store.at(19),
        },
      ],
    });
    await send(store.manager.call, { type: 'day.freeze' });
    await send(store.staff.call, {
      type: 'reception.pause',
      untilMs: store.at(20),
    });

    const page = await changes(copy.seq);
    if (page.reset) throw new Error('reset');
    expect(page.hasMore).toBe(false);
    for (const change of page.changes) {
      copy = applyChange(copy, change.patch, change.seq);
    }
    expect(copy).toEqual(await store.readLedger());
    expect(await changes(copy.seq)).toMatchObject({
      reset: false,
      seq: copy.seq,
      changes: [],
    });
  });

  it('番号が先へ飛んでいる・卓の作りが変わったときは、取り直しを求める', async () => {
    expect(await changes(99)).toEqual({ reset: true });
    const writer = api.get(LedgerWriter);
    await api
      .get(BusinessTransaction)
      .run((tx) =>
        writer.noteStructureChange(
          tx,
          store.storeId,
          'table',
          store.tableIds[0],
        ),
      );
    expect(await changes(0)).toEqual({ reset: true });
  });

  it('PIN を入れていない端末には、連絡先とアレルギーを渡さない', async () => {
    const command = store.newReservation({
      details: {
        guestName: '山田 花子',
        guestPhoneE164: '+819000000000',
        allergies: ['えび'],
        staffNote: '窓側',
      },
    });
    await send(store.staff.call, command);
    const read = async (call: Caller) => {
      const [snapshot, page] = await Promise.all([
        call('get', store.path(`/snapshot?date=${DATE}`)),
        call('get', store.path('/changes?since=0')),
      ]);
      return [
        snapshot.data.state.reservations[command.id],
        page.data.changes[0].patch[0].row,
      ];
    };
    for (const row of await read(store.device.call)) {
      expect(row).toMatchObject({
        guestName: '山田 花子',
        guestPhoneE164: null,
        allergies: [],
        staffNote: null,
      });
    }
    const operator = await store.device.signIn(store.device.staff);
    for (const row of await read(operator)) {
      expect(row).toMatchObject({
        guestPhoneE164: '+819000000000',
        allergies: ['えび'],
        staffNote: '窓側',
      });
    }
  });
});

describe('台帳の型と DB の列', () => {
  it('お試しの混んだ 1 日を丸ごと書いて読むと、同じものが返る', async () => {
    // 入力途中の予約は «2 分前» に作られる。サーバーと同じ時刻で作らないと、営業時間中だけ一致しない
    const nowMs = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(nowMs);
    const reply = await store.owner
      .call<{
        id: string;
      }>('post', `/v1/business/organizations/${store.organizationId}/stores`, {
        displayName: '練習',
        isDemo: true,
      })
      .finally(() => clock.mockRestore());
    expect(reply.status).toBe(201);
    const snapshot = async (date: string) =>
      (
        await store.owner.call(
          'get',
          `/v1/business/stores/${reply.data.id}/snapshot?date=${date}`,
        )
      ).data.state;
    const today = new Date(nowMs + 4 * 3600_000).toISOString().slice(0, 10);
    const state = await snapshot(today);
    const demo = createDemoLedger({ serviceDate: today, nowMs });
    const count = (value: object) => Object.keys(value).length;
    expect(count(state.tables)).toBe(count(demo.tables));
    expect(count(state.reservations)).toBeGreaterThan(20);
    expect(state.settings).toEqual(demo.settings);
    expect(state.periods.map((period) => period.name)).toEqual(
      demo.periods.map((period) => period.name),
    );
    // ID は店ごとに変わるので、予約番号で突き合わせて、ID 以外の全項目を比べる
    const plain = (ledger: typeof demo) =>
      Object.fromEntries(
        Object.values(ledger.reservations)
          .filter((row) => row.serviceDate === today)
          .map((row) => [
            `${row.guestName}|${row.startMs}|${row.partySize}|${row.createdMs}`,
            JSON.parse(
              JSON.stringify({
                ...row,
                code: '',
                externalId: !!row.externalId,
              }).replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, 'id'),
            ),
          ]),
      );
    const written = plain(state);
    for (const [key, row] of Object.entries(plain(demo))) {
      expect(written[key]).toBeDefined();
      expect({ ...written[key], updatedMs: 0 }).toEqual({
        ...(row as object),
        updatedMs: 0,
      });
    }
  });
});
