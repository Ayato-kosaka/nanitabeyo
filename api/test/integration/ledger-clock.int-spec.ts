import { randomUUID } from 'node:crypto';
import type { MutationsResult } from '@shared/contracts/ledger';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import { LedgerClock, LedgerRepository } from '../../src/core/ledger';
import { startTestApi, type TestApi } from './support/api';
import { createTestStore, DATE, type TestStore } from './support/store';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
afterEach(() => jest.restoreAllMocks());

const MINUTE = 60_000;
async function send(store: TestStore, command: LedgerCommand) {
  const reply = await store.manager.call<MutationsResult>(
    'post',
    store.path('/mutations'),
    store.mutation(command),
  );
  expect(reply.data.results[0].outcome).not.toBe('rejected');
}

/** 時刻が来たらすることを 1 種類ずつ残した店。23 時には全部の期限が過ぎている */
async function storeWithDueWork(): Promise<TestStore> {
  const store = await createTestStore(api, { isDemo: true });
  const [t1, t2, c1] = store.tableIds;
  await api.db.store_settings.update({
    where: { store_id: store.storeId },
    data: { auto_leave_minutes_after_paid: 10 },
  });
  const at = (
    hour: number,
    tableId: string,
    extra: Partial<Extract<LedgerCommand, { type: 'reservation.create' }>> = {},
  ) =>
    store.newReservation({
      startMs: store.at(hour),
      tableIds: [tableId],
      details: { guestName: '客' },
      ...extra,
    });
  const [overrun, paid, held, asked] = [
    at(17, t1),
    at(17, t2),
    at(20, t2),
    at(20, c1),
  ];
  // 帯が延びると、この予約と重なる（受信箱に «卓の重なり» が出る）
  const next = at(19, t1, { lockTable: true });
  for (const command of [overrun, paid, held, asked, next]) {
    await send(store, command);
  }
  const past = new Date(Date.now() - MINUTE);
  const patch = (id: string, data: object) =>
    api.db.reservations.update({ where: { id }, data });
  await patch(overrun.id, { status: 'seated', seated_at: past });
  await patch(paid.id, {
    status: 'paid',
    seated_at: past,
    paid_at: new Date(store.at(18)),
  });
  await patch(held.id, { status: 'hold', hold_expires_at: past });
  await patch(asked.id, { status: 'requested', request_expires_at: past });
  await api.db.waitlist.create({
    data: {
      store_id: store.storeId,
      kind: 'walk_in',
      service_date: new Date(DATE),
      party_size: 2,
      guest_name: '客',
      status: 'notified',
      offer_expires_at: past,
    },
  });
  return store;
}

/** 何が何回書かれたか。ID と時刻を除いて比べる */
async function written({ storeId }: TestStore) {
  const where = { store_id: storeId };
  const count = (values: string[]) =>
    Object.fromEntries(
      [...new Set(values)]
        .sort()
        .map((value) => [value, values.filter((v) => v === value).length]),
    );
  const [events, inbox, outbox, days, rows] = await Promise.all([
    api.db.reservation_events.findMany({ where }),
    api.db.inbox_items.findMany({ where }),
    api.db.outbox.findMany({ where }),
    api.db.service_days.findMany({ where }),
    api.db.reservations.findMany({ where, orderBy: { start_at: 'asc' } }),
  ]);
  return {
    events: count(events.map((row) => `${row.entity}:${row.kind}`)),
    inbox: count(
      inbox.map(
        (row) => `${row.kind}:${(row.payload as { code?: string }).code}`,
      ),
    ),
    outbox: count(outbox.map((row) => row.topic)),
    days: days.map((row) => row.state),
    reservations: count(rows.map((row) => row.status)),
  };
}

describe('時刻が来たらすること', () => {
  it('同時に 4 つ走っても、途中で落ちてやり直しても、1 回だけ走ったのと同じ', async () => {
    const clock = api.get(LedgerClock);
    const run = (store: TestStore) =>
      clock.run(
        { storeId: store.storeId, serviceDate: DATE },
        store.at(19, 0) + 5 * MINUTE,
      );
    const once = await storeWithDueWork();
    const applied = await run(once);
    expect(applied).toBeGreaterThanOrEqual(5);

    const many = await storeWithDueWork();
    // 1 つ目の操作を書いている途中で落ちる
    jest
      .spyOn(api.get(LedgerRepository), 'writeChangeLog')
      .mockRejectedValueOnce(new Error('落ちた'));
    await expect(run(many)).rejects.toThrow('落ちた');
    const counts = await Promise.all([1, 2, 3, 4].map(() => run(many)));
    expect(counts.reduce((sum, value) => sum + value, 0)).toBe(applied);
    expect(await run(many)).toBe(0);

    const [one, all] = [await written(once), await written(many)];
    expect(all).toEqual(one);
    expect(one).toMatchObject({
      days: ['frozen'],
      reservations: { cancelled: 2, confirmed: 1, left: 1, seated: 1 },
    });
  });
});

describe('端末から届いた束', () => {
  it('読めない 1 件・新しい版の 1 件があっても、残りは取り込む', async () => {
    const store = await createTestStore(api);
    const [first] = store.mutation(store.newReservation()).mutations;
    const [last] = store.mutation(store.newReservation()).mutations;
    const broken = {
      ...first,
      mutationId: randomUUID(),
      command: { type: 'reservation.create', id: 'x' },
    };
    const newer = { ...first, mutationId: randomUUID(), v: 2 };
    const unknown = {
      ...first,
      mutationId: randomUUID(),
      command: { type: 'reservation.teleport' },
    };
    const reply = await store.staff.call<MutationsResult>(
      'post',
      store.path('/mutations'),
      { mutations: [first, broken, newer, unknown, last] },
    );
    expect(reply.status).toBe(200);
    expect(
      reply.data.results.map(({ mutationId, code }) => [mutationId, code]),
    ).toEqual([
      [first.mutationId, 'ok'],
      [broken.mutationId, 'invalid_input'],
      [newer.mutationId, 'unsupported_version'],
      [unknown.mutationId, 'invalid_input'],
      [last.mutationId, 'ok'],
    ]);
    // 直した版で、同じ鍵のまま送り直せる
    const fixed = await store.staff.call<MutationsResult>(
      'post',
      store.path('/mutations'),
      {
        mutations: [
          {
            ...first,
            mutationId: newer.mutationId,
            command: store.newReservation(),
          },
        ],
      },
    );
    expect(fixed.data.results[0].code).toBe('ok');
  });

  it('時計の狂った端末の時刻は受け取った時刻に直し、言ってきた時刻も残す', async () => {
    const store = await createTestStore(api);
    const occurred = async (occurredMs: number) => {
      const body = store.mutation(store.newReservation(), { occurredMs });
      await store.staff.call('post', store.path('/mutations'), body);
      const row = await api.db.client_mutations.findUniqueOrThrow({
        where: {
          store_id_mutation_id: {
            store_id: store.storeId,
            mutation_id: body.mutations[0].mutationId,
          },
        },
      });
      return {
        atMs: row.occurred_at.getTime(),
        claimedMs: (row.result as { claimedMs?: number }).claimedMs,
      };
    };
    const now = Date.now();
    const HOUR = 60 * MINUTE;
    expect(await occurred(now - 71 * HOUR)).toEqual({
      atMs: now - 71 * HOUR,
      claimedMs: undefined,
    });
    for (const claimedMs of [now - 73 * HOUR, now + HOUR]) {
      const row = await occurred(claimedMs);
      expect(row.claimedMs).toBe(claimedMs);
      expect(Math.abs(row.atMs - Date.now())).toBeLessThan(5000);
    }
  });
});
