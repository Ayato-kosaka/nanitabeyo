import type {
  DayReport,
  DiscoveryReport,
  WeekReport,
} from '@shared/contracts/analytics';
import { totalFacts } from '@shared/domain/analytics';
import { createDemoDays, DEMO_STAFF } from '@shared/domain/ledger/demo';
import { addDays } from '@shared/domain/serviceDate';
import {
  POSTS,
  writeInsights,
} from '../../../scripts/dev-environment/seed/insights';
import { BusinessTransaction } from '../../src/core/business';
import { PracticeStore } from '../../src/core/ledger';
import { MetricsRollup } from '../../src/v1/business/analytics/metrics-rollup.service';
import { readStoreDay } from '../../src/v1/business/analytics/store-day';
import { startTestApi, type TestApi } from './support/api';
import {
  createTestRestaurant,
  createTestStore,
  type TestStore,
} from './support/store';

/**
 * #2258 見本データの掲載実績が、再集計の後も残ること。
 *
 * 【バグ】集計後の表だけに登録していたため、分析の画面を開いたときの再集計で 0 に戻っていた。
 * 開発環境の初期データと同じ関数で元の記録を登録し、集計を 2 回実行して確かめる。
 */
const TIME_ZONE = 'Asia/Tokyo';
let api: TestApi;
let store: TestStore;
let today: string;
let refresh: () => Promise<void>;

beforeAll(async () => {
  api = await startTestApi();
  store = await createTestStore(api);
  const restaurantId = await createTestRestaurant(api, '見本の店舗');
  await api.db.stores.update({
    where: { id: store.storeId },
    data: {
      restaurant_id: restaurantId,
      verification_status: 'verified',
      verified_at: new Date(),
    },
  });
  const link = {
    storeId: store.storeId,
    restaurantId,
    timezone: TIME_ZONE,
  };
  ({ today } = await readStoreDay(api.db, link));
  refresh = () => api.get(MetricsRollup).refresh(link, { isForced: true });
  const nowMs = Date.now();
  const days = createDemoDays(
    { serviceDate: today, nowMs, timeZone: TIME_ZONE },
    -15,
    0,
  );
  await api.get(BusinessTransaction).run(
    async (tx) => {
      // 試験の店舗に登録済みの卓・席種は、見本の台帳の名前と重なるため、先に削除する
      const where = { store_id: store.storeId };
      await tx.tables.deleteMany({ where });
      await tx.seat_types.deleteMany({ where });
      await tx.areas.deleteMany({ where });
      await api.get(PracticeStore).write(tx, store.storeId, days, DEMO_STAFF);
      await writeInsights(
        tx,
        {
          key: 'sample-insights',
          storeId: store.storeId,
          restaurantId,
          posts: POSTS.izakaya,
          impressions: { first: 150, last: 200 },
          staff: DEMO_STAFF,
        },
        {
          nowMs,
          today,
          days,
          photoUrl: (photo) => `https://example.com/${photo}.webp`,
        },
      );
    },
    { timeoutMs: 60_000 },
  );
}, 120_000);
afterAll(() => api?.close());

const read = async <T>(path: string): Promise<T> => {
  const reply = await store.owner.call<T>(
    'get',
    store.path(`/analytics/${path}`),
  );
  if (reply.status !== 200) throw new Error(JSON.stringify(reply.body));
  return reply.data;
};
const discovery = async () => {
  const report = await read<DiscoveryReport>(
    `discovery?from=${addDays(today, -7)}&to=${addDays(today, -1)}`,
  );
  if (report.state !== 'ready') throw new Error(report.state);
  return { ...report, updatedMs: null };
};

it('集計を 2 回実行しても、掲載実績と料理の写真が残る', async () => {
  await refresh();
  const first = await discovery();
  await refresh();
  expect(await discovery()).toEqual(first);

  expect(first.days).toHaveLength(7);
  for (const day of first.days) {
    expect(day.impressions).toBeGreaterThan(50);
    expect(day.pageViews).toBeGreaterThan(0);
  }
  expect(first.posts).toHaveLength(POSTS.izakaya.length);
  for (const post of first.posts) {
    expect(post.thumbnailUrl).toMatch(/^https:\/\/example\.com\//);
    expect(post.counts?.impressions).toBeGreaterThan(0);
  }
});

it('週間レポートと日報の、すべての項目に記録が入る', async () => {
  const week = await read<WeekReport>('week');
  const total = totalFacts(week.days);
  for (const key of ['people', 'sales', 'requested', 'declined'] as const)
    expect([key, (total[key] ?? 0) > 0]).toEqual([key, true]);
  expect(week.dishes).toHaveLength(5);
  const day = await read<DayReport>(`day?date=${addDays(today, -1)}`);
  expect(day.notes.length).toBeGreaterThan(0);
  expect(day.channels.length).toBeGreaterThan(1);
});
