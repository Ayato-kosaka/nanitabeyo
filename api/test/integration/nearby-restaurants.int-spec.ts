import { randomUUID } from 'node:crypto';
import { RestaurantsRepository } from '../../src/v1/restaurants/restaurants.repository';
import { startTestApi, type TestApi } from './support/api';

/**
 * #2087 地図の店舗検索（店名なし）が返す店舗と順序。
 *
 * 【設計】SQL は半径 1km を境に形が変わる。どちらの形でも «半径内で投稿の多い順 → 近い順、
 * 残りは投稿の無い店舗を近い順» になることを、全店舗を並べて作った期待値と比べて確かめる。
 */
const CENTER = { lat: 35.68, lng: 139.76 };
/** 緯度 1 度のおよその長さ（m）。境界の店舗は、距離の計算方法の差（0.5% 以内）より離して置く */
const METERS_PER_DEGREE = 111_000;

type Seed = {
  /** 中心から北へ何 m か */
  north: number;
  posts?: number;
  deletedPosts?: number;
  /** 店舗が登録した料理の写真（#2247） */
  storePhotos?: number;
  closed?: boolean;
};
const at = (north: number, posts = 0, rest: Partial<Seed> = {}): Seed => ({
  north,
  posts,
  ...rest,
});

const SEEDS = {
  most: at(700, 5),
  // 投稿数も座標も同じ 4 店（同じ建物の中の店舗）
  sameA: at(400, 2),
  sameB: at(400, 2),
  sameC: at(400, 2),
  sameD: at(400, 2),
  closedPosted: at(100, 4, { closed: true }),
  onlyDeletedPosts: at(150, 0, { deletedPosts: 3 }),
  someDeletedPosts: at(300, 1, { deletedPosts: 9 }),
  onlyStorePhotos: at(160, 0, { storePhotos: 3 }),
  someStorePhotos: at(200, 1, { storePhotos: 9 }),
  noPosts: at(20),
  closedNoPosts: at(30, 0, { closed: true }),
  justInside1km: at(985, 3),
  justOutside1km: at(1_015, 3),
  far: at(4_000, 7),
  farNoPosts: at(3_000),
  outside: at(9_000, 9),
} satisfies Record<string, Seed>;
type Name = keyof typeof SEEDS;

let api: TestApi;
const ids = {} as Record<Name, string>;

beforeAll(async () => {
  api = await startTestApi();
  await api.db.$executeRaw`
    INSERT INTO dish_categories (id, label_en, labels, image_url, tags)
    VALUES ('QNEARBY', 'x', '{}', '', '{}')`;
  for (const [name, seed] of Object.entries(SEEDS) as [Name, Seed][]) {
    const id = (ids[name] = randomUUID());
    await api.db.$executeRaw`
      INSERT INTO restaurants (id, google_place_id, name, name_language_code, latitude, longitude, closed_at)
      VALUES (${id}::uuid, ${id}, ${name}, 'ja', ${CENTER.lat + seed.north / METERS_PER_DEGREE}, ${CENTER.lng},
        CASE WHEN ${seed.closed ?? false} THEN now() END)`;
    const [dish] = await api.db.$queryRaw<{ id: string }[]>`
      INSERT INTO dishes (restaurant_id, category_id) VALUES (${id}::uuid, 'QNEARBY') RETURNING id`;
    await api.db.$executeRaw`
      INSERT INTO dish_media (dish_id, media_path, media_type, thumbnail_path, media_processing_status, thumbnail_processing_status, deleted_at)
      SELECT ${dish.id}::uuid, 'x', 'image', 'x', 'completed', 'completed', CASE WHEN n > ${seed.posts ?? 0} THEN now() END
      FROM generate_series(1, ${(seed.posts ?? 0) + (seed.deletedPosts ?? 0)}::int) n`;
    await api.db.$executeRaw`
      INSERT INTO dish_media (dish_id, media_path, media_type, thumbnail_path, media_processing_status, thumbnail_processing_status, owner_store_id)
      SELECT ${dish.id}::uuid, 'x', 'image', 'x', 'completed', 'completed', gen_random_uuid()
      FROM generate_series(1, ${seed.storePhotos ?? 0}::int)`;
  }
});
afterAll(() => api?.close());

const search = async (radius: number, limit: number): Promise<string[]> => {
  const rows = await api.db.$transaction((tx) =>
    api
      .get(RestaurantsRepository)
      .searchNearbyRestaurants(tx, { ...CENTER, radius, limit }),
  );
  return rows.map((row) => row.restaurant.name);
};

/** 索引も打ち切りも使わず、全店舗を並べて作る期待値 */
const expected = async (radius: number, limit: number): Promise<string[]> => {
  const all = await api.db.$queryRaw<
    {
      id: string;
      name: string;
      distance: number;
      within: boolean;
      closed: boolean;
      posts: number;
    }[]
  >`
    SELECT r.id, r.name, r.closed_at IS NOT NULL AS closed,
      ST_Distance(r.location, c.point) AS distance,
      ST_DWithin(r.location, c.point, ${radius}) AS within,
      (SELECT COUNT(*)::int FROM dishes d JOIN dish_media m ON m.dish_id = d.id
        WHERE d.restaurant_id = r.id AND m.deleted_at IS NULL AND m.owner_store_id IS NULL) AS posts
    FROM restaurants r,
      (SELECT ST_SetSRID(ST_MakePoint(${CENTER.lng}, ${CENTER.lat}), 4326)::geography AS point) c`;
  const byRank = [...all].sort(
    (a, b) =>
      b.posts - a.posts ||
      a.distance - b.distance ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const posted = byRank.filter((r) => r.within && r.posts > 0).slice(0, limit);
  const nearest = [...all]
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit)
    .filter((r) => r.within && !posted.includes(r))
    // 投稿枠に入らなかった店舗は、投稿の有無を問わず近い順に続く
    .sort((a, b) => a.distance - b.distance || (a.id < b.id ? -1 : 1));
  return [...posted, ...nearest]
    .filter((r) => !r.closed)
    .slice(0, limit)
    .map((r) => r.name);
};

describe.each([1, 25, 200, 500, 999.999, 1_000, 1_000.001, 1_100, 5_000])(
  '半径 %s m',
  (radius) => {
    it.each([1, 2, 3, 4, 5, 20, 100])('%s 件まで', async (limit) => {
      expect(await search(radius, limit)).toEqual(
        await expected(radius, limit),
      );
    });
  },
);

it('半径 1km をまたいで SQL の形が変わっても、同じ店舗を同じ順序で返す', async () => {
  const near = await search(1_000, 100);

  expect(near).toEqual(await search(1_000.001, 100));
  expect(near).toContain('justInside1km');
  expect(near).not.toContain('justOutside1km');
  expect(await search(1_100, 100)).toContain('justOutside1km');
});

it.each(['justInside1km', 'justOutside1km'] as const)(
  '半径が店舗までの距離と同じ値の前後でも、期待値と一致する（%s）',
  async (name) => {
    const [{ distance }] = await api.db.$queryRaw<{ distance: number }[]>`
      SELECT ST_Distance(location, ST_SetSRID(ST_MakePoint(${CENTER.lng}, ${CENTER.lat}), 4326)::geography) AS distance
      FROM restaurants WHERE id = ${ids[name]}::uuid`;

    expect(await search(distance - 0.01, 100)).not.toContain(name);
    expect(await search(distance + 0.01, 100)).toContain(name);
    // ST_Distance は値を丸めて返すため、同じ値のときに含むかどうかは ST_DWithin の判定に従う
    expect(await search(distance, 100)).toEqual(await expected(distance, 100));
  },
);

it('投稿の無い店舗は投稿がある店舗の後ろに並び、閉店した店舗は返さない', async () => {
  const names = await search(1_000, 100);

  expect(names.slice(0, 2)).toEqual(['most', 'justInside1km']);
  // 投稿数と距離が同じ店舗は id の順
  expect(names.slice(2, 6)).toEqual(
    (['sameA', 'sameB', 'sameC', 'sameD'] as const)
      .slice()
      .sort((a, b) => (ids[a] < ids[b] ? -1 : 1)),
  );
  // 削除済みの投稿と、店舗が登録した写真は数えない
  expect(names.slice(6)).toEqual([
    'someStorePhotos',
    'someDeletedPosts',
    'noPosts',
    'onlyDeletedPosts',
    'onlyStorePhotos',
  ]);
});
