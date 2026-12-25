import { randomUUID } from 'node:crypto';
import type { RestaurantDishes } from '@shared/contracts/dishes';
import type {
  ItemsResult,
  MenuCatalog,
  MenuMediaInput,
} from '@shared/contracts/menus';
import type { UploadedMenuPhoto } from '@shared/contracts/storeMedia';
import type { DishMediaEntry, SearchDishMediaResponse } from '@shared/v1/res';
import sharp = require('sharp');
import { CloudTasksService } from '../../../src/core/cloud-tasks/cloud-tasks.service';
import { ResizeImageService } from '../../../src/internal/resize-image/resize-image.service';
import type { Caller, TestApi } from './api';
import { createTestUser } from './auth';
import {
  createTestRestaurant,
  createTestStore,
  setPageVisibility,
  type TestStore,
} from './store';

/** #2246 料理の登録と、一般向けの画面の読み取り。画面と同じ API だけを使う */
export type Shop = { store: TestStore; restaurantId: string };
type Item = ItemsResult['items'][number];

/** 料理の種類 */
export async function createTestCategories(api: TestApi): Promise<void> {
  await api.db.$executeRaw`
    INSERT INTO dish_categories (id, label_en, labels, image_url, tags) VALUES
      ('Q1', 'Karaage', '{"ja":"唐揚げ"}', '', '{}'), ('Q2', 'Yakitori', '{"ja":"焼き鳥"}', '', '{}'),
      ('Q3', 'Beer', '{"ja":"ビール"}', '', '{Q40050}')`;
  await api.db.$executeRaw`
    INSERT INTO dish_category_variants (dish_category_id, surface_form)
    VALUES ('Q1', '唐揚げ'), ('Q1', 'からあげ'), ('Q2', '焼き鳥'), ('Q3', 'ビール')`;
}

let shopCount = 0;
/** 店舗認証が完了し、店舗ページを公開した店舗。isVerified が false なら、どちらも行う前の店舗 */
export async function openShop(api: TestApi, isVerified = true): Promise<Shop> {
  const store = await createTestStore(api);
  const restaurantId = await createTestRestaurant(api, '料理の試験の店舗');
  // ほかの試験の店舗が、店舗提案の候補に入らない場所へ離す
  shopCount += 1;
  await api.db.$executeRaw`
    UPDATE restaurants SET latitude = ${20 + shopCount} WHERE id = ${restaurantId}::uuid`;
  await api.db.stores.update({
    where: { id: store.storeId },
    data: {
      restaurant_id: restaurantId,
      ...(isVerified && {
        verification_status: 'verified',
        verified_at: new Date(),
      }),
    },
  });
  await setPageVisibility(
    api,
    { storeId: store.storeId, restaurantId },
    isVerified,
  );
  return { store, restaurantId };
}

/** 料理を登録する。省略した項目は、公開中の唐揚げ 680 円（税込） */
export const addDishes = (store: TestStore, items: readonly object[]) =>
  store.manager.call<ItemsResult>('post', store.path('/menu-items'), {
    items: items.map((item) => ({
      id: randomUUID(),
      name: '鶏の唐揚げ',
      priceAmount: 680,
      dishCategoryId: 'Q1',
      isPublished: true,
      ...item,
    })),
  });
/** 登録した料理。失敗した場合は、応答を表示して止まる */
export async function newDishes(
  store: TestStore,
  items: readonly object[],
): Promise<readonly Item[]> {
  const { status, body, data } = await addDishes(store, items);
  expect([status, status === 201 ? null : body]).toEqual([201, null]);
  return data.items;
}
export const newDish = async (
  store: TestStore,
  item: object = {},
): Promise<Item> => (await newDishes(store, [item]))[0];
export const changeDish = (store: TestStore, id: string, set: object) =>
  store.manager.call<ItemsResult>('patch', store.path('/menu-items'), {
    items: [{ id, set }],
  });
export const readCatalog = async (store: TestStore): Promise<MenuCatalog> =>
  (await store.manager.call<MenuCatalog>('get', store.path('/menu-items')))
    .data;
export async function addSection(
  store: TestStore,
  name: string,
): Promise<string> {
  const id = randomUUID();
  const input = { id, name };
  const reply = await store.manager.call(
    'post',
    store.path('/menu-sections'),
    input,
  );
  expect(reply.status).toBe(201);
  return id;
}

// ---- 写真 ----

export const jpeg = (width = 1600, height = 2400, background = '#a33') =>
  sharp({ create: { width, height, channels: 3, background } })
    .jpeg()
    .toBuffer();
export const uploadPhoto = async (
  api: TestApi,
  store: TestStore,
  { body, user = store.manager, query = '' }: UploadOptions = {},
) =>
  api.caller({
    authorization: `Bearer ${user.token}`,
    'content-type': 'image/jpeg',
  })<UploadedMenuPhoto>(
    'post',
    store.path(`/media/menu-photos${query}`),
    body ?? (await jpeg()),
  );
type UploadOptions = {
  body?: Buffer;
  user?: { token: string };
  query?: string;
};
export const uploaded = async (
  api: TestApi,
  store: TestStore,
): Promise<MenuMediaInput> => ({
  uploadPath: (await uploadPhoto(api, store)).data.uploadPath,
});

type Resize = Parameters<ResizeImageService['resizeAndStoreImage']>[0];
/** 縮小の処理を待たせておき、`run` で本番と同じサービスに実行させる */
export function holdResizes(api: TestApi) {
  const queued: Resize[] = [];
  jest
    .spyOn(CloudTasksService.prototype, 'enqueueResizeImage')
    .mockImplementation(async (task) => {
      queued.push(task);
    });
  return {
    queued,
    run: async () => {
      for (const task of queued.splice(0))
        await api.get(ResizeImageService).resizeAndStoreImage(task);
    },
  };
}

// ---- 一般向けのアプリ ----

/** ログインしていない利用者 */
export const visitorOf = (api: TestApi): Caller =>
  api.caller({
    authorization: `Bearer ${createTestUser({ isAnonymous: true }).token}`,
  });
export async function createReader(
  api: TestApi,
): Promise<{ userId: string; call: Caller }> {
  const user = createTestUser();
  await api.db.users.create({
    data: {
      id: user.userId,
      username: `u${user.userId.slice(0, 8)}`,
      preferred_locale: 'ja',
    },
  });
  return {
    userId: user.userId,
    call: api.caller({ authorization: `Bearer ${user.token}` }),
  };
}
/** 利用者の投稿。userId が null の場合は、外部から取り込んだ写真 */
export async function createPost(
  api: TestApi,
  restaurantId: string,
  { userId, categoryId = 'Q1', impressions = 0, likes = 0 }: PostOptions,
): Promise<string> {
  const category = { restaurant_id: restaurantId, category_id: categoryId };
  const dish = await api.db.dishes.upsert({
    where: { restaurant_id_category_id: category },
    create: category,
    update: {},
  });
  const post = await api.db.dish_media.create({
    data: {
      dish_id: dish.id,
      user_id: userId,
      media_type: 'image',
      media_path: 'test/post.webp',
      thumbnail_path: 'test/post-256.webp',
      media_processing_status: 'completed',
      thumbnail_processing_status: 'completed',
      created_at: new Date('2026-01-01'),
      dish_media_analysis_results: {
        create: { impr_total: impressions, like_total: likes },
      },
    },
  });
  return post.id;
}
type PostOptions = {
  userId: string | null;
  categoryId?: string;
  impressions?: number;
  likes?: number;
};

/** 店舗詳細の «この店の料理» */
export async function readDishes(
  api: TestApi,
  restaurantId: string,
  query = '',
): Promise<RestaurantDishes> {
  const { status, data } = await visitorOf(api)<RestaurantDishes>(
    'get',
    `/v1/restaurants/${restaurantId}/dishes${query}`,
  );
  expect(status).toBe(200);
  return data;
}
/** お客様に表示される料理名。写真のある料理、価格の一覧の順 */
export const dishNames = ({ cards, priceList }: RestaurantDishes): string[] => [
  ...cards.map((card) => card.name),
  ...priceList.flatMap(({ dishes }) => dishes.map((dish) => dish.name)),
];
/** 店舗提案 */
export async function readSuggested(
  api: TestApi,
  restaurantId: string,
  categoryId = 'Q1',
): Promise<DishMediaEntry[]> {
  const { latitude, longitude } = await api.db.restaurants.findUniqueOrThrow({
    where: { id: restaurantId },
    select: { latitude: true, longitude: true },
  });
  const { status, data } = await visitorOf(api)<SearchDishMediaResponse>(
    'get',
    `/v1/dish-media/search?location=${latitude},${longitude}&radius=500&categoryId=${categoryId}&limit=5`,
  );
  expect(status).toBe(200);
  return data;
}
/** 公開済みのアプリが使用する、店舗詳細の投稿の一覧 */
export const readRestaurantMedia = async (
  api: TestApi,
  restaurantId: string,
): Promise<DishMediaEntry[]> =>
  (
    await visitorOf(api)<{ data: DishMediaEntry[] }>(
      'get',
      `/v1/restaurants/${restaurantId}/dish-media`,
    )
  ).data.data;
export const idsOf = (entries: readonly DishMediaEntry[]): string[] =>
  entries.map((entry) => entry.dish_media.id);
