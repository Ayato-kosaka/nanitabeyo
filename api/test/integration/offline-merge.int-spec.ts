import { randomUUID } from 'node:crypto';
import type { InboxList } from '@shared/contracts/inbox';
import type { ChangesPage, MutationsResult } from '@shared/contracts/ledger';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import { reconcile } from '@shared/domain/ledger/merge';
import { toServiceTime } from '@shared/domain/serviceDate';
import { startTestApi, type TestApi } from './support/api';
import { createTestStore, DATE, type TestStore } from './support/store';

/**
 * 切れていた端末が、溜めた操作をあとから送る。先に届いた操作とぶつかったときに、
 * 台帳・受信箱・返事がそろうことを、本物の API と DB で確かめる（規則そのものは shared の merge.test.ts）。
 */
let api: TestApi;
let store: TestStore;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
beforeEach(async () => {
  store = await createTestStore(api);
});

const MINUTE = 60_000;
/** 10 分前に押して、いま届いた */
const offline = async (
  command: LedgerCommand,
  minutesAgo = 10,
  serviceDate = DATE,
) => {
  const { data } = await store.staff.call<MutationsResult>(
    'post',
    store.path('/mutations'),
    store.mutation(command, {
      occurredMs: Date.now() - minutesAgo * MINUTE,
      serviceDate,
    }),
  );
  return data.results[0];
};
const online = (command: LedgerCommand) => offline(command, 0);
const openInbox = async () =>
  (
    await api.db.inbox_items.findMany({
      where: { store_id: store.storeId, status: 'open' },
      orderBy: { created_at: 'asc' },
      select: { kind: true, reservation_id: true },
    })
  ).map((item) => [item.kind, item.reservation_id]);
const tablesOf = async (id: string) =>
  ((await store.readLedger()).seats[id] ?? []).map((seat) => seat.tableId);
const [phone, details] = ['phone' as const, { guestName: '客' }];

it('2 台が同じ卓に別の予約を入れた: 先に届いたほうが卓を持ち、もう片方は別の卓へ', async () => {
  const [t1] = store.tableIds;
  const take = () =>
    store.newReservation({ source: phone, tableIds: [t1], details });
  const [first, second] = [take(), take()];
  expect(await online(first)).toMatchObject({ code: 'ok' });
  const late = await offline(second);
  expect(late.outcome).not.toBe('rejected');
  expect(await tablesOf(first.id)).toEqual([t1]);
  const [moved] = await tablesOf(second.id);
  expect(moved).toBeDefined();
  expect(moved).not.toBe(t1);
});

it('戻ったら満席だった電話の予約: 捨てずに «席が未定» で残し、受信箱で知らせる', async () => {
  for (let i = 0; i < 3; i++) {
    await online(store.newReservation({ details }));
  }
  const promised = store.newReservation({ details });
  const late = await offline(promised);
  expect(late).toMatchObject({ code: 'unassigned' });
  expect(late.seq).not.toBeNull();
  const row = (await store.readLedger()).reservations[promised.id];
  expect(row).toMatchObject({ status: 'confirmed', isUnassigned: true });
  expect(await openInbox()).toContainEqual(['overlap', promised.id]);
  // つながっている端末で、満席の時刻に入れようとしたときは断る
  expect(await online(store.newReservation({ details }))).toMatchObject({
    outcome: 'rejected',
    code: 'full',
  });
});

describe('折り返し連絡として受けた電話の予約 (#2368)', () => {
  const callbacks = async (status: string) =>
    (
      await store.owner.call<InboxList>(
        'get',
        store.path(`/inbox?status=${status}`),
      )
    ).data.items.filter(({ payload }) => payload.code === 'callback');

  it('席が決まっても要対応に残り、ほかの端末でも表示する。連絡を記録すると対応済みになる', async () => {
    const before = await store.readLedger();
    const command = store.newReservation({
      source: phone,
      details,
      needsCallback: true,
    });
    expect(await offline(command)).toMatchObject({ outcome: 'applied' });
    expect(await tablesOf(command.id)).toHaveLength(1);
    const [item] = await callbacks('open');
    expect(item).toMatchObject({
      kind: 'delivery_failed',
      reservation: { id: command.id, guestName: '客' },
    });
    // ほかの端末は、前回からの変更として受け取る
    const { data } = await store.owner.call<ChangesPage>(
      'get',
      store.path(`/changes?since=${before.seq}`),
    );
    expect(JSON.stringify(data)).toContain(item.id);
    // 送り直しても 1 件のまま
    await offline(command);
    expect(await callbacks('open')).toHaveLength(1);

    await online({ type: 'inbox.resolve', id: item.id });
    expect(await callbacks('open')).toEqual([]);
    expect(await callbacks('done')).toMatchObject([
      { id: item.id, handledName: expect.any(String) },
    ]);
  });

  it('選んだ卓が先に使われていて、別の卓へ移した場合も残る', async () => {
    const [t1] = store.tableIds;
    await online(store.newReservation({ tableIds: [t1], details }));
    const late = store.newReservation({
      source: phone,
      tableIds: [t1],
      details,
      needsCallback: true,
    });
    expect(await offline(late)).toMatchObject({ code: 'table_moved' });
    expect(await callbacks('open')).toHaveLength(1);
  });

  it('切断中に連絡まで済ませた予約は、接続後に満席でも、折り返しだけが対応済みになる', async () => {
    for (let i = 0; i < 3; i++) {
      await online(store.newReservation({ details }));
    }
    const command = store.newReservation({
      source: phone,
      details,
      needsCallback: true,
    });
    // 切断中の端末が作る項目の ID は、端末の台帳に同じ操作を当てたときのもの
    const empty = await createTestStore(api);
    const local = reconcile(await empty.readLedger(), command, {
      nowMs: Date.now(),
      actor: { kind: 'staff', id: null, name: null },
      channel: 'staff',
      batchId: 'local',
      newId: () => randomUUID(),
    }).decision;
    if (!local.ok) throw new Error(local.reason.code);
    const [{ id }] = Object.values(local.state.inbox);
    expect(await offline(command)).toMatchObject({ code: 'unassigned' });
    expect(await offline({ type: 'inbox.resolve', id })).toMatchObject({
      outcome: 'applied',
    });
    expect(await callbacks('open')).toEqual([]);
    expect(await callbacks('done')).toMatchObject([{ id }]);
    expect(await openInbox()).toEqual([['overlap', command.id]]);
  });

  it('空席がある時刻の仮予約は、要対応に表示しない', async () => {
    await offline(store.newReservation({ source: phone, details }));
    expect(await openInbox()).toEqual([]);
  });
});

it('2 台が同じ予約を直した: アレルギーは合わせ、別々の項目は両方生かす', async () => {
  const command = store.newReservation({
    details: { guestName: '山田', allergies: ['えび'] },
  });
  await online(command);
  const base = (await store.readLedger()).reservations[command.id];
  const change = (changes: object): LedgerCommand => ({
    type: 'reservation.update',
    id: command.id,
    changes,
    base: {
      lockNo: base.lockNo,
      values: { allergies: base.allergies, occasion: null },
    },
  });
  await online(change({ allergies: ['えび', 'そば'] }));
  const late = await offline(
    change({ allergies: ['えび', '卵'], occasion: '誕生日' }),
    0.01,
  );
  expect(late.outcome).toBe('merged');
  const after = (await store.readLedger()).reservations[command.id];
  expect([...after.allergies].sort()).toEqual(['えび', 'そば', '卵'].sort());
  expect(after.occasion).toBe('誕生日');
});

it('客がネットで取り消したあとに «来店» が届いた: 来店を採り、受信箱で確かめる', async () => {
  // 先の日の予約は «来店» にできないので、いまの営業日でたどる
  await api.db.service_periods.updateMany({
    where: { store_id: store.storeId },
    data: { start_minute: 300, last_entry_minute: 1725, end_minute: 1740 },
  });
  const { day_end_hour: dayEndHour } =
    await api.db.store_settings.findUniqueOrThrow({
      where: { store_id: store.storeId },
      select: { day_end_hour: true },
    });
  const startMs = Math.floor(Date.now() / (15 * MINUTE)) * 15 * MINUTE;
  const { serviceDate } = toServiceTime(
    new Date(startMs),
    'Asia/Tokyo',
    dayEndHour,
  );
  const today = async (command: LedgerCommand, minutesAgo = 0) =>
    offline(command, minutesAgo, serviceDate);
  const command = store.newReservation({ startMs, details });
  expect(await today(command)).toMatchObject({ code: 'ok' });
  const { lockNo } = (await store.readLedger(serviceDate)).reservations[
    command.id
  ];
  await today({
    type: 'reservation.action',
    id: command.id,
    action: 'cancel',
    cancelledBy: 'guest',
  });
  const late = await today(
    {
      type: 'reservation.action',
      id: command.id,
      action: 'seat',
      base: { lockNo },
    },
    0.01,
  );
  expect(late).toMatchObject({
    outcome: 'conflict',
    code: 'arrived_after_cancel',
  });
  const after = await store.readLedger(serviceDate);
  expect(after.reservations[command.id].status).toBe('seated');
  expect(after.seats[command.id]).toHaveLength(1);
  expect(await openInbox()).toContainEqual(['offline_conflict', command.id]);
});

it('1 束の途中の 1 件が断られても、前後の操作は効く', async () => {
  const good = [
    store.newReservation({ details }),
    store.newReservation({ startMs: store.at(20), details }),
  ];
  const missing: LedgerCommand = {
    type: 'reservation.action',
    id: store.storeId,
    action: 'cancel',
  };
  const one = (command: LedgerCommand) => store.mutation(command).mutations[0];
  const { data } = await store.staff.call<MutationsResult>(
    'post',
    store.path('/mutations'),
    { mutations: [one(good[0]), one(missing), one(good[1])] },
  );
  expect(data.results.map((result) => result.code)).toEqual([
    'ok',
    'not_found',
    'ok',
  ]);
  expect(data.results.map((result) => result.seq)).toEqual([1, null, 2]);
});
