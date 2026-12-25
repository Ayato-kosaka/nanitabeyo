import { randomUUID } from 'node:crypto';
import { addDays, toServiceTime } from '@shared/domain/serviceDate';
import { BusinessTransaction } from '../../src/core/business';
import { PracticeStore } from '../../src/core/ledger';
import { PracticeService } from '../../src/v1/business/stores/practice.service';
import { startTestApi, type TestApi } from './support/api';
import { createTestStore, type TestStore } from './support/store';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());

// 9 日分の予約を 1 件ずつ判定に通す処理を、1 つのテストで何度も行う
jest.setTimeout(120_000);
const DAY_MS = 24 * 3600_000;
const today = () => toServiceTime(new Date(), 'Asia/Tokyo', 29).serviceDate;
const refreshAll = () => api.get(PracticeService).refreshAll();

/** 練習用の店舗を、`daysAgo` 日前に作ったことにする */
async function createPracticeStore(daysAgo: number): Promise<string> {
  const storeId = randomUUID();
  const organization = await api.db.organizations.create({
    data: { name: 'テスト', created_by: randomUUID() },
    select: { id: true },
  });
  await api.db.stores.create({
    data: {
      id: storeId,
      organization_id: organization.id,
      display_name: '練習用の店舗',
      is_demo: true,
      store_settings: { create: {} },
      store_sync: { create: {} },
    },
  });
  await api
    .get(BusinessTransaction)
    .run(
      (tx) =>
        api
          .get(PracticeStore)
          .fill(tx, storeId, { nowMs: Date.now() - daysAgo * DAY_MS }),
      { timeoutMs: 30_000 },
    );
  return storeId;
}
async function countByDay(storeId: string): Promise<Map<string, number>> {
  const rows = await api.db.reservations.groupBy({
    by: ['service_date'],
    where: { store_id: storeId },
    _count: true,
  });
  return new Map(
    rows.map((row) => [
      row.service_date.toISOString().slice(0, 10),
      row._count,
    ]),
  );
}
const window = () =>
  Array.from({ length: 9 }, (_, n) => addDays(today(), n - 1));

describe('練習用の店舗の予約の入れ直し', () => {
  it('10 日前に作った店舗でも、前日から 7 日後まで予約がある。前日の客は会計まで済んでいる', async () => {
    const storeId = await createPracticeStore(10);
    expect((await countByDay(storeId)).get(today())).toBeUndefined();

    expect(await refreshAll()).toBeGreaterThan(0);
    const counts = await countByDay(storeId);
    for (const date of window()) {
      expect([date, (counts.get(date) ?? 0) > 5]).toEqual([date, true]);
    }
    const yesterday = await api.db.reservations.groupBy({
      by: ['status'],
      where: {
        store_id: storeId,
        service_date: new Date(addDays(today(), -1)),
      },
      _count: true,
    });
    const countOf = (status: string) =>
      yesterday.find((row) => row.status === status)?._count ?? 0;
    expect(countOf('left')).toBeGreaterThan(5);
    expect(countOf('seated')).toBe(0);

    // 1 日に何度動いても、件数は増えない
    await refreshAll();
    expect(await countByDay(storeId)).toEqual(counts);
  });

  it('卓・コース・スタッフの変更は残し、削除した卓には予約を入れない', async () => {
    const storeId = await createPracticeStore(3);
    const tables = await api.db.tables.findMany({
      where: { store_id: storeId },
      orderBy: { sort_order: 'asc' },
      select: { id: true, name: true },
    });
    const [renamed, stopped] = tables;
    await api.db.tables.update({
      where: { id: renamed.id },
      data: { name: '窓側' },
    });
    await api.db.reservation_tables.deleteMany({
      where: { table_id: stopped.id },
    });
    await api.db.tables.delete({ where: { id: stopped.id } });
    await api.db.courses.updateMany({
      where: { store_id: storeId },
      data: { is_active: false },
    });
    await api.db.staff.updateMany({
      where: { store_id: storeId },
      data: { is_active: false },
    });

    await refreshAll();
    const counts = await countByDay(storeId);
    expect(window().every((date) => (counts.get(date) ?? 0) > 5)).toBe(true);
    expect(
      await api.db.tables.count({ where: { store_id: storeId, name: '窓側' } }),
    ).toBe(1);
    const from = new Date(addDays(today(), -1));
    expect(
      await api.db.reservation_courses.count({
        where: {
          reservations: { store_id: storeId, service_date: { gte: from } },
        },
      }),
    ).toBe(0);
    expect(
      await api.db.reservations.count({
        where: {
          store_id: storeId,
          service_date: { gte: from },
          taken_by_staff_id: { not: null },
        },
      }),
    ).toBe(0);
  });

  it('練習用でない店舗は、直接呼んでも断り、予約に触れない', async () => {
    const store: TestStore = await createTestStore(api);
    await store.manager.call(
      'post',
      store.path('/mutations'),
      store.mutation(store.newReservation()),
    );
    const before = await countByDay(store.storeId);
    expect([...before.values()]).toEqual([1]);

    const practice = api.get(PracticeStore);
    const days = await practice.prepare(api.db, store.storeId);
    await expect(
      api
        .get(BusinessTransaction)
        .run((tx) => practice.replace(tx, store.storeId, days)),
    ).rejects.toThrow('PRACTICE_STORE_ONLY');
    await refreshAll();
    expect(await countByDay(store.storeId)).toEqual(before);
  });
});
