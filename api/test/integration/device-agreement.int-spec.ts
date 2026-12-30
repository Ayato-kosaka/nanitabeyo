import { randomUUID } from 'node:crypto';
import type { StoreAvailability } from '@shared/contracts/booking';
import type { MutationsResult } from '@shared/contracts/ledger';
import type { MoveProposal } from '@shared/domain/availability';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import type { Decision } from '@shared/domain/ledger/decide';
import { slotsOf } from '@shared/domain/ledger/select';
import type { LedgerState } from '@shared/domain/ledger/types';
import { decideCommand } from '../../../app-business/app/offline/engine';
import { LedgerClock } from '../../src/core/ledger';
import { startTestApi, type TestApi } from './support/api';
import { createTestStore, DATE, type TestStore } from './support/store';

/**
 * 端末は、返事を待たずに自分の判定で画面を変える。API の判定と違うと、登録できたと見せた予約が
 * あとから断られ、別の卓へ動く。端末の判定（offline/engine）と API の返事を、同じ台帳・同じ操作で突き合わせる。
 */
let api: TestApi;
let store: TestStore;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
beforeEach(async () => {
  store = await createTestStore(api, { tables: 5 });
  // 4 名卓 3・2 名卓 2・カウンター 5 席。同じ大きさの卓を並べて、前後の空き時間で選ぶ場面を作る
  const [t4, t5, counter] = store.tableIds.slice(-3);
  await api.db.tables.updateMany({
    where: { id: { in: [t4, t5] } },
    data: { max_party: 2 },
  });
  await api.db.tables.update({
    where: { id: counter },
    data: { max_party: 5, is_shared: true, priority: 900 },
  });
});

const seatsOf = (state: LedgerState) =>
  Object.fromEntries(
    Object.values(state.reservations)
      .map(({ id }) => [id, (state.seats[id] ?? []).map((s) => s.tableId)])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
/** 端末が写しで判定し、同じ操作を API に送って、理由・詳細・決まった卓を比べる */
async function both(command: LedgerCommand): Promise<Decision> {
  const mutationId = randomUUID();
  const occurredMs = Date.now();
  const local = decideCommand(await store.readLedger(), command, {
    nowMs: occurredMs,
    actor: { kind: 'staff', id: null, name: null },
    mutationId,
    history: new Map(),
  });
  const { data } = await store.staff.call<MutationsResult>(
    'post',
    store.path('/mutations'),
    store.mutation(command, { mutationId, occurredMs }),
  );
  const { outcome, reason, warnings } = data.results[0];
  const sent = JSON.parse(JSON.stringify(local.ok ? null : local.reason));
  expect({ isAccepted: outcome !== 'rejected', reason }).toEqual({
    isAccepted: local.ok,
    reason: sent,
  });
  if (local.ok) {
    expect(warnings.map((warning) => warning.code)).toEqual(
      local.warnings.map((warning) => warning.code),
    );
    expect(seatsOf(await store.readLedger())).toEqual(seatsOf(local.state));
  }
  return local;
}
async function freeze() {
  await api
    .get(LedgerClock)
    .run({ storeId: store.storeId, serviceDate: DATE }, store.at(16));
  expect((await store.readLedger()).day?.state).toBe('frozen');
}
const proposalOf = (decision: Decision): MoveProposal | null =>
  !decision.ok && decision.reason.code === 'moves_unconfirmed'
    ? decision.reason.details.moveProposal
    : null;

it('席の移動の案・確認した登録・確認の出し直しが、端末と API で一致する', async () => {
  const [t1] = store.tableIds;
  const seated = store.newReservation({ tableIds: [t1], lockTable: false });
  await both(seated);
  // ほかの 4 名卓とカウンターを埋めて、2 名を 2 名卓へ移すほかに空きが無いようにする
  const others = [...store.tableIds.slice(1, 3), store.tableIds[5]];
  for (const tableId of others) {
    await both(store.newReservation({ partySize: 4, tableIds: [tableId] }));
  }
  await freeze();
  const command = store.newReservation({ partySize: 4 });
  const first = proposalOf(await both(command))!;
  expect(first.moves).toMatchObject([
    { reservationId: seated.id, from: [t1], to: [expect.any(String)] },
  ]);

  const startMs = seated.startMs + 15 * 60_000;
  await both({
    type: 'reservation.update',
    id: seated.id,
    changes: { startMs },
  });
  const stale = await both({ ...command, confirmedMoves: first });
  if (stale.ok || stale.reason.code !== 'moves_changed')
    throw new Error('確認した内容が古いのに、案を出し直さない');
  const renewed = stale.reason.details.moveProposal!;
  expect(renewed.moves[0].startMs).toBe(startMs);
  expect((await both({ ...command, confirmedMoves: renewed })).ok).toBe(true);
});

it('無作為の予約でも、決まる卓・断る理由・席の移動の案が、端末と API で一致する', async () => {
  let seed = 11;
  const next = (max: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % max;
  };
  const request = (extra: object = {}) =>
    store.newReservation({
      startMs: store.at(17 + next(4), next(4) * 15),
      partySize: 1 + next(4),
      ...extra,
    });
  /** スタッフが 4 名卓に置いた 2 名の予約。4 名を受けるには、2 名卓へ移す必要がある */
  const pair = () => {
    const tableIds = [store.tableIds[next(3)]];
    return request({ partySize: 2, tableIds, lockTable: false });
  };
  for (let i = 0; i < 6; i += 1) {
    await both(pair());
    await both(request());
  }
  await freeze();

  for (let i = 0; i < 24; i += 1) {
    if (i % 2 === 0) await both(pair());
    const command = request({ partySize: 3 + next(2) });
    const proposal = proposalOf(await both(command));
    if (!proposal) continue;
    // 半分は、確認している間に、移す予約の時刻が変わる
    if (next(2) === 0) {
      await both({
        type: 'reservation.update',
        id: proposal.moves[0].reservationId,
        changes: { startMs: proposal.moves[0].startMs + 15 * 60_000 },
      });
    }
    await both({ ...command, confirmedMoves: proposal });
  }
  // 空席の一覧も、端末の計算と API の返事が同じ
  for (const partySize of [2, 3, 4]) {
    const { data } = await store.staff.call<StoreAvailability>(
      'get',
      store.path(`/availability?date=${DATE}&partySize=${partySize}`),
    );
    const local = slotsOf(await store.readLedger(), {
      nowMs: Date.now(),
      channel: 'staff',
      partySize,
      proposesMoves: true,
    });
    expect(data.slots).toEqual(JSON.parse(JSON.stringify(local.slots)));
  }
}, 120_000);
