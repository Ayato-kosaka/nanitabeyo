import { randomUUID } from 'node:crypto';
import type { LedgerCalendar, MutationsResult } from '@shared/contracts/ledger';
import { calendarDayOf } from '@shared/domain/ledger/calendar';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import { addDays } from '@shared/domain/serviceDate';
import { type Caller, startTestApi, type TestApi } from './support/api';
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

async function send(call: Caller, command: LedgerCommand, serviceDate = DATE) {
  const reply = await call<MutationsResult>(
    'post',
    store.path('/mutations'),
    store.mutation(command, { serviceDate }),
  );
  expect(reply.status).toBe(200);
  return reply.data.results[0];
}
const calendar = (from: string, to: string, call = store.viewer.call) =>
  call<LedgerCalendar>('get', store.path(`/calendar?from=${from}&to=${to}`));

describe('カレンダー', () => {
  it('日ごとの組数・人数・空きが、その日の台帳を開いて数えたものと同じになる', async () => {
    const next = addDays(DATE, 1);
    await send(store.staff.call, store.newReservation({ partySize: 3 }));
    const cancelled = store.newReservation();
    await send(store.staff.call, cancelled);
    await send(store.staff.call, {
      type: 'reservation.action',
      id: cancelled.id,
      action: 'cancel',
    });
    await send(
      store.staff.call,
      store.newReservation({ startMs: store.at(20, 0, next) }),
      next,
    );
    const seated = Object.values((await store.readLedger()).seats).flat();
    const used = seated.filter((seat) => seat.isBlocking).map((s) => s.tableId);
    const blocked = await send(store.staff.call, {
      type: 'block.add',
      blocks: [
        {
          id: randomUUID(),
          // どの卓に入るかは決まっていない。予約の無い 4 名卓を塞ぐ
          tableId: store.tableIds.slice(0, 2).find((id) => !used.includes(id))!,
          startMs: store.at(17),
          endMs: store.at(23),
        },
      ],
    });
    expect(blocked.outcome).toBe('applied');
    await api.db.calendar_overrides.create({
      data: {
        store_id: store.storeId,
        service_date: new Date(addDays(DATE, 2)),
        kind: 'closed',
      },
    });

    const { status, data } = await calendar(DATE, addDays(DATE, 2));
    expect(status).toBe(200);
    expect(data.days).toHaveLength(3);
    expect(data.days[0]).toEqual({
      date: DATE,
      groups: 1,
      covers: 3,
      walkIns: { groups: 0, covers: 0 },
      unassigned: 0,
      tables: 3,
      periods: [
        {
          id: store.servicePeriodId,
          name: 'ディナー',
          groups: 1,
          covers: 3,
          freeTables: 1,
          freeSeats: 0,
        },
      ],
    });
    expect(data.days[1]).toMatchObject({ groups: 1, covers: 2 });
    expect(data.days[2]).toMatchObject({ groups: 0, periods: [] });
    for (const day of data.days) {
      expect(day).toEqual(calendarDayOf(await store.readLedger(day.date)));
    }
  });

  it('長すぎる期間・逆さまの期間・ほかの店の人は断る', async () => {
    expect((await calendar(DATE, addDays(DATE, 62))).status).toBe(400);
    expect((await calendar(DATE, addDays(DATE, 61))).status).toBe(200);
    expect((await calendar(DATE, addDays(DATE, -1))).status).toBe(400);
    const other = await createTestStore(api);
    const reply = await calendar(DATE, DATE, other.manager.call);
    expect([403, 404]).toContain(reply.status);
  });
});

describe('締め', () => {
  it('締めたあとの変更を «確かめた» にでき、元に戻せる。スタッフには許さない', async () => {
    await send(store.manager.call, { type: 'day.freeze' });
    await send(store.staff.call, store.newReservation());
    expect((await send(store.staff.call, { type: 'day.review' })).outcome).toBe(
      'rejected',
    );
    const reviewed = await send(store.manager.call, { type: 'day.review' });
    expect(reviewed.outcome).toBe('applied');
    const state = await store.readLedger();
    expect(state.day?.state).toBe('frozen');
    expect(Object.keys(state.day!.reviewedSnapshot!)).toHaveLength(1);
    await send(store.manager.call, {
      type: 'batch.undo',
      batchId: reviewed.mutationId,
    });
    expect(
      Object.keys((await store.readLedger()).day!.reviewedSnapshot!),
    ).toHaveLength(0);
  });

  it('自動で固めるか、確かめてから固めるかを切り替えると、店の設定に残る', async () => {
    const before = (await store.readLedger()).settings.freezeMode;
    const mode = before === 'auto' ? 'manual_confirm' : 'auto';
    const result = await send(store.manager.call, {
      type: 'day.freeze_mode',
      mode,
    });
    expect(result.outcome).toBe('applied');
    expect((await store.readLedger()).settings.freezeMode).toBe(mode);
  });
});
