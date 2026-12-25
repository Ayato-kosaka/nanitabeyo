import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { GetRestaurantOpeningHoursResponse } from '@shared/v1/res';
import { DishMediaRepository } from '../../src/v1/dish-media/dish-media.repository';
import { DishesRepository } from '../../src/v1/dishes/dishes.repository';
import { RestaurantsRepository } from '../../src/v1/restaurants/restaurants.repository';
import { startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import { databaseName } from './support/env';
import { createTestRestaurant } from './support/store';

/**
 * #2194 店舗向けの migration が当たっていない DB。
 *
 * 【設計】API は migration より先に本番へ出ることがある。一般向けの店舗の画面と、店舗の取り込みが
 * その間も動くことを、列と表を実際に取り除いた Postgres で確かめる（模擬の DB では、Prisma が
 * 読む列の過不足が分からない）。取り除く列は 20261224T0050 のロールバックと同じ。
 */
/** API の接続は表の定義を変えられない。このファイル専用の DB を、作成したときと同じ接続で変更する */
const alterAsOwner = (...statements: string[]) =>
  execFileSync(
    'psql',
    [
      '-X',
      '-q',
      '-v',
      'ON_ERROR_STOP=1',
      '-d',
      databaseName(),
      ...statements.flatMap((sql) => ['-c', `SET search_path TO dev; ${sql}`]),
    ],
    {
      env: {
        PGHOST: '/tmp',
        PGPORT: '55440',
        PGUSER: 'postgres',
        PGOPTIONS: '--client-min-messages=warning',
        ...process.env,
      },
    },
  );

let api: TestApi;
let restaurantId: string;
beforeAll(async () => {
  api = await startTestApi();
  restaurantId = await createTestRestaurant(api, '先に出た API の店');
  await api.db.$executeRaw`
    INSERT INTO restaurant_links (restaurant_id, kind, value, source, fetched_at)
    VALUES (${restaurantId}::uuid, 'phone', '+81312340009', 'official_site', now())`;
  alterAsOwner(
    'DROP SCHEMA business, booking, payments, ads, voice CASCADE',
    'ALTER TABLE restaurants DROP COLUMN closed_at, DROP COLUMN locked_columns',
    'ALTER TABLE restaurant_links DROP COLUMN hidden_at, DROP COLUMN checked_at, DROP COLUMN check_result',
    'ALTER TABLE restaurant_reports DROP COLUMN store_id CASCADE, DROP COLUMN store_answer, DROP COLUMN store_answered_by, DROP COLUMN store_answered_at',
    'ALTER TABLE restaurant_hours_exceptions DROP CONSTRAINT restaurant_hours_exceptions_pkey',
    'ALTER TABLE restaurant_hours_exceptions DROP COLUMN slot_no',
    'ALTER TABLE restaurant_hours_exceptions ADD PRIMARY KEY (restaurant_id, source, exception_date)',
  );
});
afterAll(() => api?.close());

const visitor = () =>
  api.caller({
    authorization: `Bearer ${createTestUser({ isAnonymous: true }).token}`,
  });

it.each(['', '/opening-hours', '/profile', '/dish-media'])(
  '一般向けの GET /v1/restaurants/:id%s が開く',
  async (path) => {
    const { status } = await visitor()(
      'get',
      `/v1/restaurants/${restaurantId}${path}`,
    );
    expect(status).toBe(200);
  },
);

it('閉店の列が無くても、店舗の検索と料理の提案が動く', async () => {
  const near = await visitor()(
    'get',
    '/v1/restaurants/search?lat=35.68&lng=139.76&radius=50000&limit=20',
  );
  expect(near.status).toBe(200);
  await expect(
    api.db.$transaction((tx) =>
      api
        .get(DishMediaRepository)
        .findDishMediaIds(
          tx,
          { location: '35.68,139.76', radius: 50000, categoryId: 'none' },
          randomUUID(),
        ),
    ),
  ).resolves.toEqual([]);
});

it('取り込みの臨時休業は、列が無くても返る', async () => {
  await api.db.$executeRaw`
    INSERT INTO restaurant_hours_exceptions (restaurant_id, source, exception_date, is_closed, fetched_at)
    VALUES (${restaurantId}::uuid, 'official_site', (now() AT TIME ZONE 'Asia/Tokyo')::date + 3, true, now())`;
  const { data } = await visitor()<GetRestaurantOpeningHoursResponse>(
    'get',
    `/v1/restaurants/${restaurantId}/opening-hours`,
  );
  expect(data.exceptions).toMatchObject([{ spans: [] }]);
});

it('来店客からの訂正の報告を受け付ける', async () => {
  const reporter = createTestUser();
  await api.db.$executeRaw`
    INSERT INTO users (id, username, display_name, preferred_locale) VALUES (${reporter.userId}::uuid, ${reporter.userId.slice(0, 20)}, 'x', 'ja')
    ON CONFLICT DO NOTHING`;
  const { status } = await api.caller({
    authorization: `Bearer ${reporter.token}`,
  })('post', '/v1/restaurant-reports', { restaurantId, field: 'closed' });
  expect(status).toBe(201);
});

it('取り込みは、鍵の列が無ければすべての列を従来どおり書く', async () => {
  const filled = await api.db.$transaction((tx) =>
    api.get(RestaurantsRepository).fillMissingAddress(tx, {
      restaurantId,
      address: '別の住所',
      countryCode: 'JP',
      subterritoryCode: null,
    }),
  );
  expect(filled).toBe(1);
  const after = await api.db.$transaction((tx) =>
    api.get(DishesRepository).createOrGetRestaurant(
      tx,
      {
        google_place_id: restaurantId,
        name: 'x',
        name_language_code: 'ja',
        latitude: 0,
        longitude: 0,
        image_path: 'new.jpg',
      },
      restaurantId,
      { updateImagePath: true },
    ),
  );
  expect(after).toMatchObject({ image_path: 'new.jpg' });
});
