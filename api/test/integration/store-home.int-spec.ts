import { randomUUID } from 'node:crypto';
import type { StoreHome } from '@shared/contracts/home';
import { addDays } from '@shared/domain/serviceDate';
import { readStoreDay } from '../../src/v1/business/analytics/store-day';
import { startTestApi, type TestApi } from './support/api';
import { addPastReservation } from './support/past-reservation';
import {
  createTestRestaurant,
  createTestStore,
  type TestStore,
} from './support/store';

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
    timezone: 'Asia/Tokyo',
  }));
});

const home = async (query = '', call = store.owner.call) => {
  const reply = await call<StoreHome>('get', store.path(`/home?${query}`));
  if (reply.status !== 200) throw new Error(JSON.stringify(reply.body));
  return reply.data;
};
/** 予約 1 件と、その変更の記録 */
const booked = async (
  date: string,
  events: {
    kind: string;
    minute: number;
    actor?: string;
    batch?: string;
    changes?: object;
  }[],
  status: 'confirmed' | 'hold' | 'deleted' = 'confirmed',
) => {
  const id = await addPastReservation(api, store.storeId, date, {
    status,
    people: 4,
    guest: { name: '見本 花子', phoneE164: '+819000000001' },
  });
  const base = Date.now() - 60 * 60_000;
  for (const { kind, minute, actor = 'staff', batch, changes = {} } of events) {
    await api.db.reservation_events.create({
      data: {
        store_id: store.storeId,
        reservation_id: id,
        kind,
        actor_kind: actor,
        actor_name: actor === 'staff' ? '見本 太郎' : null,
        batch_id: batch ?? randomUUID(),
        changes,
        occurred_at: new Date(base + minute * 60_000),
      },
    });
  }
  return id;
};

describe('ホーム', () => {
  it('始めたばかりの店舗では、比べる値を null で返す', async () => {
    const { upcoming, ...rest } = await home();
    expect(rest).toMatchObject({ today, discovery: null, changes: [] });
    expect(upcoming.map(({ date }) => date)).toEqual(
      Array.from({ length: 7 }, (_, index) => addDays(today, index)),
    );
    expect(upcoming[0]).toEqual({
      date: today,
      isClosed: false,
      groups: 0,
      people: 0,
      usualPeople: null,
    });
    const reply = await store.owner.call('get', store.path('/home?date=x'));
    expect(reply.status).toBe(400);
  });

  it('変更の履歴は、1 回の操作につき 1 行を新しい順に返す', async () => {
    const batch = randomUUID();
    const row = { from: null, to: { guestName: '見本 花子' } };
    const first = await booked(addDays(today, 2), [
      { kind: 'created', minute: 1, batch, changes: { row } },
      { kind: 'confirmed', minute: 1, batch },
      { kind: 'table_moved', minute: 2, actor: 'auto_assign' },
      {
        kind: 'changed',
        minute: 5,
        changes: {
          partySize: { from: 2, to: 4 },
          staffNote: { from: null, to: '窓際' },
        },
      },
    ]);
    const second = await booked(today, [
      { kind: 'created', minute: 3, actor: 'guest' },
      { kind: 'changed', minute: 4, actor: 'system' },
      { kind: 'paid', minute: 6 },
    ]);
    // お客様が入力している途中のもの・押し間違いで消したもの・古い予約は、履歴に入れない
    await booked(today, [{ kind: 'created', minute: 7 }], 'hold');
    await booked(today, [{ kind: 'created', minute: 7 }], 'deleted');
    await booked(addDays(today, -8), [{ kind: 'created', minute: 7 }]);

    const { changes } = await home();
    expect(
      changes.map(({ kind, reservation }) => [kind, reservation.id]),
    ).toEqual([
      ['changed', first],
      ['created', second],
      ['created', first],
    ]);
    expect(changes[0]).toMatchObject({
      actor: { kind: 'staff', name: '見本 太郎' },
      changes: { partySize: { from: 2, to: 4 }, staffNote: { to: '窓際' } },
      reservation: {
        serviceDate: addDays(today, 2),
        partySize: 4,
        guestName: '見本 花子',
        source: 'phone',
      },
    });
    // 予約を足した記録には、氏名などの行がまるごと入っている
    expect(changes[2].changes).toEqual({});

    // 日付を選ぶと、その日の予約の履歴だけになる
    const other = await home(`date=${addDays(today, 2)}`);
    expect(other.changes.map(({ reservation }) => reservation.id)).toEqual([
      first,
      first,
    ]);
  });

  it('元に戻した操作は、戻した記録だけを返す', async () => {
    const swap = (from: string, to: string) => ({ status: { from, to } });
    // 着席 → 元に戻す
    const seated = await booked(today, [
      { kind: 'created', minute: 1 },
      { kind: 'seated', minute: 2, changes: swap('confirmed', 'seated') },
      // 卓を使う時間は、戻すときに計算し直すため、前後の値が逆にならないことがある
      {
        kind: 'undone',
        minute: 3,
        changes: { ...swap('seated', 'confirmed'), endMs: { from: 9, to: 7 } },
      },
    ]);
    // キャンセル → 元に戻す → もう一度キャンセル
    const cancelled = await booked(today, [
      { kind: 'cancelled', minute: 4, changes: swap('confirmed', 'cancelled') },
      { kind: 'undone', minute: 5, changes: swap('cancelled', 'confirmed') },
      { kind: 'cancelled', minute: 6, changes: swap('confirmed', 'cancelled') },
    ]);
    const { changes } = await home();
    expect(
      changes.map(({ kind, reservation }) => [kind, reservation.id]),
    ).toEqual([
      ['cancelled', cancelled],
      ['undone', cancelled],
      ['undone', seated],
      ['created', seated],
    ]);
  });

  it('お客様の情報を見る権限が無い担当者には、氏名とメモを伏せる', async () => {
    await booked(today, [
      {
        kind: 'changed',
        minute: 1,
        changes: {
          partySize: { from: 2, to: 4 },
          staffNote: { from: null, to: '窓際' },
        },
      },
    ]);
    const [change] = (await home('', store.device.call)).changes;
    expect(change.changes).toEqual({
      partySize: { from: 2, to: 4 },
      staffNote: { from: null, to: null },
    });
    expect(JSON.stringify(change)).not.toContain('+8190');
  });

  it('掲載の実績は、昨日までの 7 日を前の 7 日と比べ、分析の権限がある人にだけ返す', async () => {
    const restaurantId = await createTestRestaurant(api, 'テスト食堂');
    await api.db.stores.update({
      where: { id: store.storeId },
      data: { restaurant_id: restaurantId },
    });
    await home();
    await api.db.daily_store_metrics.deleteMany({
      where: { restaurant_id: restaurantId },
    });
    const add = (daysAgo: number, impressions: number) =>
      api.db.daily_store_metrics.create({
        data: {
          restaurant_id: restaurantId,
          date: new Date(addDays(today, -daysAgo)),
          impressions,
          page_views: 1,
        },
      });
    for (let day = 0; day <= 7; day++) await add(day, 10);
    const { discovery } = await home();
    expect(discovery).toMatchObject({
      impressions: 70,
      pageViews: 7,
      previousImpressions: null,
      days: [10, 10, 10, 10, 10, 10, 10],
    });
    for (let day = 8; day <= 14; day++) await add(day, 5);
    expect((await home()).discovery?.previousImpressions).toBe(35);
    expect((await home('', store.staff.call)).discovery).toBeNull();
  });

  it('ほかの店舗のホームは返さない', async () => {
    const other = await createTestStore(api);
    const { status } = await other.owner.call('get', store.path('/home'));
    expect([403, 404]).toContain(status);
  });
});
