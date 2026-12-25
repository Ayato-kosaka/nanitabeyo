import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  DishCategoryChoice,
  ItemsResult,
  MenuDetail,
  MenuPhotoInput,
  PublicMenus,
} from '@shared/contracts/menus';
import type { Page } from '@shared/contracts/common';
import type { OpsContent } from '@shared/contracts/ops';
import type { UploadedMenuPhoto } from '@shared/contracts/storeMedia';
import { addDays } from '@shared/domain/serviceDate';
import type {
  DishMediaEntry,
  QueryMeDishMapPinsResponse,
  QueryMyDishesResponse,
  SearchDishMediaResponse,
} from '@shared/v1/res';
import sharp = require('sharp');
import { CloudTasksService } from '../../src/core/cloud-tasks/cloud-tasks.service';
import { ResizeImageService } from '../../src/internal/resize-image/resize-image.service';
import { stopMenuPhoto } from '../../src/v1/business/menus/menu-photos.service';
import { startTestApi, type Caller, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  createTestRestaurant,
  createTestStore,
  passSecondFactor,
  setPageVisibility,
  type TestStore,
} from './support/store';

/**
 * #2247 品目に付けた写真が、一般向けの店舗提案に出るまで。
 * 登録 → 縮小 → 公開 → 提案と店舗詳細 → 非公開・品切れ・削除 を、画面と同じ API だけで通す。
 */
let api: TestApi;
type Resize = Parameters<ResizeImageService['resizeAndStoreImage']>[0];
let queued: Resize[] = [];

beforeAll(async () => {
  api = await startTestApi();
  jest
    .spyOn(CloudTasksService.prototype, 'enqueueResizeImage')
    .mockImplementation(async (task) => {
      queued.push(task);
    });
  await api.db.$executeRaw`
    INSERT INTO dish_categories (id, label_en, labels, image_url, tags) VALUES
      ('Q1', 'Karaage', '{"ja":"唐揚げ"}', '', '{}'), ('Q2', 'Yakitori', '{"ja":"焼き鳥"}', '', '{}')`;
  await api.db.$executeRaw`
    INSERT INTO dish_category_variants (dish_category_id, surface_form)
    VALUES ('Q1', '唐揚げ'), ('Q1', 'からあげ'), ('Q2', '焼き鳥')`;
});
beforeEach(() => {
  queued = [];
});
afterAll(() => api.close());

/** 積まれた縮小の処理を、本番と同じサービスで実行する */
async function runResizes(): Promise<void> {
  for (const task of queued.splice(0))
    await api.get(ResizeImageService).resizeAndStoreImage(task);
}
type Shop = { store: TestStore; restaurantId: string };
async function openShop(): Promise<Shop> {
  const store = await createTestStore(api);
  const restaurantId = await createTestRestaurant(api, '写真のある店');
  // ほかのテストの店舗が、提案の候補に入らない場所へ離す
  shopCount += 1;
  await api.db.$executeRaw`
    UPDATE restaurants SET latitude = ${20 + shopCount} WHERE id = ${restaurantId}::uuid`;
  await api.db.stores.update({
    where: { id: store.storeId },
    data: {
      restaurant_id: restaurantId,
      verification_status: 'verified',
      verified_at: new Date(),
    },
  });
  await setListed({ store, restaurantId }, true);
  return { store, restaurantId };
}
let shopCount = 0;
const setListed = ({ store, restaurantId }: Shop, isPublished: boolean) =>
  setPageVisibility(api, { storeId: store.storeId, restaurantId }, isPublished);

/** メニューの掲載期間を、今日から何日後か（負なら前）で決める */
const setPeriod = (
  menuId: string,
  { from, until }: { from?: number; until?: number },
) => {
  const today = new Date().toISOString().slice(0, 10);
  const day = (offset?: number) =>
    offset === undefined ? null : new Date(addDays(today, offset));
  return api.db.restaurant_menus.update({
    where: { id: menuId },
    data: { valid_from: day(from), valid_until: day(until) },
  });
};

const jpeg = (width: number, height: number, background = '#a33') =>
  sharp({ create: { width, height, channels: 3, background } })
    .jpeg()
    .toBuffer();
async function upload(
  store: TestStore,
  body?: Buffer,
  user = store.manager,
  query = '',
) {
  return api.caller({
    authorization: `Bearer ${user.token}`,
    'content-type': 'image/jpeg',
  })<UploadedMenuPhoto>(
    'post',
    store.path(`/media/menu-photos${query}`),
    body ?? (await jpeg(1600, 2400)),
  );
}
const uploaded = async (store: TestStore): Promise<MenuPhotoInput> => ({
  uploadPath: (await upload(store)).data.uploadPath,
});
async function newMenu(store: TestStore): Promise<string> {
  const id = randomUUID();
  const reply = await store.manager.call('post', store.path('/menus'), {
    id,
    name: 'ディナー',
    kind: 'dinner',
  });
  expect(reply.status).toBe(201);
  return id;
}
const addItem = (store: TestStore, menuId: string, item: object) =>
  store.manager.call<ItemsResult>(
    'post',
    store.path(`/menus/${menuId}/items`),
    {
      items: [
        {
          id: randomUUID(),
          name: '鶏の唐揚げ',
          priceAmount: 680,
          dishCategoryId: 'Q1',
          ...item,
        },
      ],
    },
  );
const setItem = (store: TestStore, id: string, set: object) =>
  store.manager.call<ItemsResult>('patch', store.path('/menu-items'), {
    items: [{ id, set }],
  });
const publish = (store: TestStore, menuId: string) =>
  store.manager.call('post', store.path(`/menus/${menuId}/publish`), {});

/** 写真を 1 枚付けた唐揚げを公開した店舗 */
async function shopWithPhoto() {
  const shop = await openShop();
  const { store } = shop;
  const menuId = await newMenu(store);
  const created = await addItem(store, menuId, {
    photos: [await uploaded(store)],
  });
  expect(created.status).toBe(201);
  const [item] = created.data.items;
  expect((await publish(store, menuId)).status).toBe(200);
  await runResizes();
  return { ...shop, menuId, itemId: item.id, photoId: item.photos[0].id };
}

const visitor = () =>
  api.caller({
    authorization: `Bearer ${createTestUser({ isAnonymous: true }).token}`,
  });
/** 一般向けの «店舗提案» */
async function suggested(
  restaurantId: string,
  categoryId = 'Q1',
): Promise<DishMediaEntry[]> {
  const { latitude, longitude } = await api.db.restaurants.findUniqueOrThrow({
    where: { id: restaurantId },
    select: { latitude: true, longitude: true },
  });
  const reply = await visitor()<SearchDishMediaResponse>(
    'get',
    `/v1/dish-media/search?location=${latitude},${longitude}&radius=500&categoryId=${categoryId}&limit=5`,
  );
  expect(reply.status).toBe(200);
  return reply.data;
}
const idsOf = (entries: readonly DishMediaEntry[]) =>
  entries.map((entry) => entry.dish_media.id);
const opened = async (id: string) =>
  (
    await visitor()<{ items: DishMediaEntry[]; notFound: string[] }>(
      'get',
      `/v1/dish-media?ids=${id}`,
    )
  ).data;
const inDetail = async (restaurantId: string) =>
  (
    await visitor()<{ data: DishMediaEntry[] }>(
      'get',
      `/v1/restaurants/${restaurantId}/dish-media`,
    )
  ).data.data;

/** 店舗の代表画像（一覧・地図・店舗ページで使う縮小画像）のファイル */
const coverOf = async (restaurantId: string) =>
  fileOf(
    (
      await visitor()<{ restaurant: { imageUrls?: { sm: string } } }>(
        'get',
        `/v1/restaurants/${restaurantId}`,
      )
    ).data.restaurant.imageUrls?.sm ?? null,
  );
const fileOf = (url: string | null) => url && new URL(url).pathname;

async function createReader(): Promise<{ userId: string; call: Caller }> {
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
/** 利用者の投稿（`userId` が null なら、外部から取り込んだ写真）を、表示回数つきで作る */
async function createPost(
  restaurantId: string,
  { userId, impressions = 0 }: { userId: string | null; impressions?: number },
): Promise<string> {
  const category = { restaurant_id: restaurantId, category_id: 'Q1' };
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
      dish_media_analysis_results: { create: { impr_total: impressions } },
    },
  });
  return post.id;
}
/** 写真のある店舗と同じ場所に、投稿が 1 件ずつある店舗を作る */
async function neighbours(shop: Shop, count: number, impressions: number) {
  const { userId } = await createReader();
  const { latitude, longitude } = await api.db.restaurants.findUniqueOrThrow({
    where: { id: shop.restaurantId },
    select: { latitude: true, longitude: true },
  });
  const posts: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const id = await createTestRestaurant(api, `近くの店 ${index}`);
    await api.db.$executeRaw`
      UPDATE restaurants SET latitude = ${latitude}, longitude = ${longitude} WHERE id = ${id}::uuid`;
    posts.push(await createPost(id, { userId, impressions }));
  }
  return { userId, posts };
}

describe('登録した写真が、一般向けの店舗提案に出る', () => {
  it('縦長に切り抜いた複数の写真が、料理カテゴリーの料理として登録され、公開と縮小の後に出る', async () => {
    const { store, restaurantId } = await openShop();
    // 横長の写真を送っても 9:16 になる。左端を選ぶと、左端が残る
    const left = await sharp({
      create: { width: 3200, height: 1600, channels: 3, background: '#fff' },
    })
      .composite([{ input: await jpeg(1000, 1600, '#000'), left: 0, top: 0 }])
      .jpeg()
      .toBuffer();
    const first = await upload(store, left, store.manager, '?x=0&y=50');
    expect(first.status).toBe(201);
    expect(first.data.width / first.data.height).toBeCloseTo(9 / 16, 2);
    const preview = await api.caller()(
      'get',
      new URL(first.data.previewUrl).pathname,
    );
    expect(preview.status).toBe(200);
    const { channels } = await sharp(preview.body as Buffer).stats();
    expect(channels[0].mean).toBeLessThan(5);

    const menuId = await newMenu(store);
    const photos = [
      { uploadPath: first.data.uploadPath },
      await uploaded(store),
    ];
    const created = await addItem(store, menuId, { photos });
    expect(created.status).toBe(201);
    const [item] = created.data.items;
    expect(item.photos).toHaveLength(2);

    const rows = await api.db.dish_media.findMany({
      where: { id: { in: item.photos.map((photo) => photo.id) } },
      include: { dishes: true },
    });
    for (const row of rows)
      expect(row).toMatchObject({
        owner_store_id: store.storeId,
        user_id: null,
        media_type: 'image',
        dishes: { restaurant_id: restaurantId, category_id: 'Q1' },
      });

    // 公開の前と、縮小の前は出ない
    await runResizes();
    expect(await suggested(restaurantId)).toEqual([]);
    expect((await publish(store, menuId)).status).toBe(200);

    const [entry, ...rest] = await suggested(restaurantId);
    expect(rest).toEqual([]); // 1 店舗から 1 件
    expect(item.photos.map((photo) => photo.id)).toContain(entry.dish_media.id);
    expect(entry.dish_media).toMatchObject({
      isStorePhoto: true,
      isMine: false,
      user_id: null,
      media_processing_status: 'completed',
    });
    expect(entry.dish_media).not.toHaveProperty('owner_store_id');
    expect(entry.restaurant.id).toBe(restaurantId);
    expect(entry.dish.category_id).toBe('Q1');
    const shown = await api.caller()(
      'get',
      new URL(entry.dish_media.mediaUrl as string).pathname,
    );
    const { width = 0, height = 1 } = await sharp(
      shown.body as Buffer,
    ).metadata();
    expect(width / height).toBeCloseTo(9 / 16, 2);

    // 店舗詳細の料理の一覧と、店舗ページのメニューにも出る
    expect((await inDetail(restaurantId)).length).toBeGreaterThan(0);
    const menus = await visitor()<PublicMenus>(
      'get',
      `/v1/restaurants/${restaurantId}/menus`,
    );
    const [shownItem] = menus.data.menus[0].sections[0].items;
    expect(shownItem.photos.map((photo) => photo.id)).toEqual(
      item.photos.map((photo) => photo.id),
    );
  });

  it('縮小が終わるまでは、公開していても出ない', async () => {
    const { store, restaurantId } = await openShop();
    const menuId = await newMenu(store);
    await addItem(store, menuId, { photos: [await uploaded(store)] });
    await publish(store, menuId);
    expect(await suggested(restaurantId)).toEqual([]);
    expect(queued.map((task) => [task.column, task.size])).toEqual([
      ['media_path', 1024],
      ['thumbnail_path', 256],
    ]);
    await runResizes();
    expect(await suggested(restaurantId)).toHaveLength(1);
  });
});

describe('提供していない料理の写真は出ない', () => {
  it('品切れ・非表示・メニューの非公開・掲載の停止・掲載期間の外で消え、戻すと出る', async () => {
    const shop = await shopWithPhoto();
    const { store, restaurantId, menuId, itemId, photoId } = shop;
    const stock = (state: string) =>
      store.manager.call('post', store.path('/menu-items/stock'), {
        itemIds: [itemId],
        state,
      });
    const cases: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
      ['品切れ', () => stock('today'), () => stock('available')],
      [
        '非表示',
        () => setItem(store, itemId, { isHidden: true }),
        () => setItem(store, itemId, { isHidden: false }),
      ],
      [
        'メニューの非公開',
        () =>
          store.manager.call('post', store.path(`/menus/${menuId}/unpublish`)),
        () => publish(store, menuId),
      ],
      ['掲載の停止', () => setListed(shop, false), () => setListed(shop, true)],
      [
        '掲載期間の開始前',
        () => setPeriod(menuId, { from: 3 }),
        () => setPeriod(menuId, {}),
      ],
      [
        '掲載期間の終了後',
        () => setPeriod(menuId, { until: -3 }),
        () => setPeriod(menuId, {}),
      ],
    ];
    for (const [name, stop, resume] of cases) {
      await stop();
      expect([name, idsOf(await suggested(restaurantId))]).toEqual([name, []]);
      expect([name, idsOf(await inDetail(restaurantId))]).toEqual([name, []]);
      // 品切れの間も、保存した写真と共有したリンクは開ける
      const { items, notFound } = await opened(photoId);
      expect([name, items.length, notFound.length]).toEqual(
        name === '品切れ' ? [name, 1, 0] : [name, 0, 1],
      );
      await resume();
      expect([name, idsOf(await suggested(restaurantId))]).toEqual([
        name,
        [photoId],
      ]);
    }
  });

  it('保存した一覧と地図では、掲載していない写真を «削除された投稿» として返し、画像を返さない', async () => {
    const shop = await shopWithPhoto();
    const { store, restaurantId, menuId, itemId, photoId } = shop;
    const { dish_id: dishId } = await api.db.dish_media.findUniqueOrThrow({
      where: { id: photoId },
    });
    // 保存した人と、写真を見て «食べた» を記録した人
    const saver = await createReader();
    const eater = await createReader();
    await api.db.reactions.create({
      data: {
        user_id: saver.userId,
        target_type: 'dish_media',
        target_id: photoId,
        action_type: 'save',
        created_at: new Date(),
        created_version: 'test',
        lock_no: 0,
      },
    });
    await api.db.dish_reviews.create({
      data: {
        dish_id: dishId,
        user_id: eater.userId,
        rating: 5,
        comment: 'おいしい',
        original_language_code: 'ja',
        created_dish_media_id: photoId,
      },
    });
    const seen = async ({ call }: { call: Caller }) => {
      const pins = await call<QueryMeDishMapPinsResponse>(
        'get',
        '/v1/users/me/dishes/map-pins',
      );
      const list = await call<QueryMyDishesResponse>(
        'get',
        '/v1/users/me/dishes',
      );
      expect([pins.status, list.status]).toEqual([200, 200]);
      const [pin] = pins.data.data;
      const [row] = list.data.data;
      return {
        pin: [pin?.representativeThumbnailUrl !== null, pin?.isOwnMediaDeleted],
        list: [row?.dishMedia !== null, row?.isOwnMediaDeleted],
        oldest: list.data.meta.oldestOccurredAt !== null,
        restaurantId: pin?.restaurant.id,
      };
    };
    const shown = {
      pin: [true, false],
      list: [true, false],
      oldest: true,
      restaurantId,
    };
    const removed = { ...shown, pin: [false, true], list: [false, true] };
    const cases: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
      [
        '非表示',
        () => setItem(store, itemId, { isHidden: true }),
        () => setItem(store, itemId, { isHidden: false }),
      ],
      [
        'メニューの非公開',
        () =>
          store.manager.call('post', store.path(`/menus/${menuId}/unpublish`)),
        () => publish(store, menuId),
      ],
      ['掲載の停止', () => setListed(shop, false), () => setListed(shop, true)],
      [
        '掲載期間の外',
        () => setPeriod(menuId, { until: -3 }),
        () => setPeriod(menuId, {}),
      ],
    ];
    for (const [name, stop, resume] of cases) {
      await stop();
      expect([name, await seen(saver)]).toEqual([name, removed]);
      expect([name, await seen(eater)]).toEqual([name, removed]);
      await resume();
      expect([name, await seen(saver)]).toEqual([name, shown]);
      expect([name, await seen(eater)]).toEqual([name, shown]);
    }
  });

  it('共有したリンクの画像も、掲載していない間は既定の画像になる', async () => {
    const shop = await shopWithPhoto();
    const { store, itemId, photoId } = shop;
    const made = await visitor()<{ url: string }>('post', '/v1/share-links', {
      target: { type: 'dish_media', params: { ids: [photoId] } },
      locale: 'ja-JP',
    });
    expect(made.status).toBe(201);
    const image = async () => {
      const { pathname } = new URL(made.data.url);
      const reply = await api.caller()('get', `${pathname}/og-image`);
      expect(reply.status).toBe(302);
      return new URL(reply.location as string).pathname;
    };
    const original = await image();
    expect(original).not.toBe('/og/ja-JP.jpg');
    await setItem(store, itemId, { isHidden: true });
    expect(await image()).toBe('/og/ja-JP.jpg');
    await setItem(store, itemId, { isHidden: false });
    expect(await image()).toBe(original);
    await setListed(shop, false);
    expect(await image()).toBe('/og/ja-JP.jpg');
  });

  it('品目から外した写真は、保存した人には «削除された投稿» と表示される', async () => {
    const { store, itemId, photoId, restaurantId } = await shopWithPhoto();
    const { data } = await setItem(store, itemId, { photos: [] });
    expect(data.items[0].photos).toEqual([]);
    expect(await suggested(restaurantId)).toEqual([]);
    const row = await api.db.dish_media.findUniqueOrThrow({
      where: { id: photoId },
    });
    expect(row.deleted_at).not.toBeNull();

    // «元に戻す» で、同じ写真として戻る
    await setItem(store, itemId, { photos: [{ id: photoId }] });
    expect(idsOf(await suggested(restaurantId))).toEqual([photoId]);
  });
});

describe('運営の審査', () => {
  async function createOperator(): Promise<Caller> {
    const user = createTestUser();
    await api.db.operators.create({
      data: { user_id: user.userId, role: 'support' },
    });
    await passSecondFactor(api, user);
    return api.caller({ authorization: `Bearer ${user.token}` });
  }

  it('料理の写真も審査の一覧に出て、掲載を停止すると一般向けから消える。店舗は同じ写真を戻せない', async () => {
    const { store, restaurantId, itemId, photoId } = await shopWithPhoto();
    const operator = await createOperator();
    const listed = async () =>
      (
        await operator<Page<OpsContent>>(
          'get',
          '/v1/admin/contents?kind=menu_photo',
        )
      ).data.items.filter((content) => content.storeId === store.storeId);
    expect(await listed()).toMatchObject([
      { kind: 'menu_photo', id: photoId, title: '鶏の唐揚げ' },
    ]);
    const unpublish = await operator(
      'post',
      `/v1/admin/contents/menu_photo/${photoId}/unpublish`,
      { reason: '料理と関係のない画像のため' },
    );
    expect(unpublish.status).toBe(204);
    expect(await listed()).toEqual([]);
    expect(await suggested(restaurantId)).toEqual([]);
    expect((await opened(photoId)).notFound).toEqual([photoId]);
    const again = await setItem(store, itemId, { photos: [{ id: photoId }] });
    expect(again.status).toBe(404);
  });

  it('停止した写真は、同じ画像の送り直しでも、別の料理の複製からも、再び掲載できない', async () => {
    const { store, restaurantId } = await openShop();
    const menuId = await newMenu(store);
    const input = await uploaded(store);
    const { data } = await addItem(store, menuId, { photos: [input] });
    const [item] = data.items;
    const [photo] = item.photos;
    // 別の料理の品目が同じ写真を使うと、写真は料理ごとの行になる
    const other = await addItem(store, menuId, {
      name: '焼き鳥',
      dishCategoryId: 'Q2',
      photos: [{ id: photo.id }],
    });
    const [otherItem] = other.data.items.filter((row) => row.name === '焼き鳥');
    const [copy] = otherItem.photos;
    expect(copy.id).not.toBe(photo.id);
    await publish(store, menuId);
    await runResizes();
    expect(idsOf(await suggested(restaurantId, 'Q2'))).toEqual([copy.id]);

    const operator = await createOperator();
    const stopped = await operator(
      'post',
      `/v1/admin/contents/menu_photo/${photo.id}/unpublish`,
      { reason: '使用の許諾が無い画像のため' },
    );
    expect(stopped.status).toBe(204);
    expect(await suggested(restaurantId, 'Q1')).toEqual([]);
    expect(await suggested(restaurantId, 'Q2')).toEqual([]);

    const attempts: [string, MenuPhotoInput[]][] = [
      ['同じ画像の送り直し', [input]],
      ['停止した写真', [{ id: photo.id }]],
      ['複製した写真', [{ id: copy.id }]],
    ];
    for (const [name, photos] of attempts) {
      const replied = await setItem(store, item.id, { photos });
      expect([name, replied.status]).toEqual([name, 404]);
      const added = await addItem(store, menuId, {
        name: '新しい品目',
        dishCategoryId: 'Q2',
        photos,
      });
      expect([name, added.status]).toEqual([name, 404]);
    }
    expect(await suggested(restaurantId, 'Q1')).toEqual([]);
    expect(await suggested(restaurantId, 'Q2')).toEqual([]);
    // 停止していない写真は、これまでどおり登録できる
    const fresh = await setItem(store, item.id, {
      photos: [await uploaded(store)],
    });
    expect(fresh.status).toBe(200);
  });
});

describe('API を前の版へ戻す手順', () => {
  /** 手順書に書いた SQL をそのまま実行する。手順書だけが変わって、動かない SQL が残ることを防ぐ */
  const runbook = readFileSync(
    join(__dirname, '../../../docs/runbooks/release-store-features.md'),
    'utf8',
  );
  const run = async (name: string) => {
    const sql = runbook.match(
      new RegExp(`<!-- sql:${name} -->\\s*\`\`\`sql\\n([\\s\\S]*?)\`\`\``),
    )?.[1];
    expect([name, sql]).toEqual([name, expect.any(String)]);
    return api.db.$executeRawUnsafe(
      (sql as string).replace('public.', `${process.env.DB_SCHEMA ?? 'dev'}.`),
    );
  };

  it('店舗の写真だけを一般向けから外し、復元しても、運営が停止した写真と店舗が外した写真は戻らない', async () => {
    const shop = await shopWithPhoto();
    const { store, restaurantId, menuId, photoId } = shop;
    const add = async () => {
      const { data } = await addItem(store, menuId, {
        photos: [await uploaded(store)],
      });
      return data.items.at(-1) as ItemsResult['items'][number];
    };
    const [stopped, removed] = [await add(), await add()];
    await runResizes();
    await stopMenuPhoto(api.db, stopped.photos[0].id);
    await setItem(store, removed.id, { photos: [] });
    const { userId } = await createReader();
    const postId = await createPost(restaurantId, { userId });
    const photoIds = [photoId, stopped.photos[0].id, removed.photos[0].id];
    const shown = async () =>
      idsOf((await opened([postId, ...photoIds].join())).items).sort();
    const before = await shown();
    expect(before).toEqual([photoId, postId].sort());

    await run('hide-store-photos');
    expect(await shown()).toEqual([postId]);
    // 切り替えの前後で 2 回実行しても、結果は変わらない
    expect(await run('hide-store-photos')).toBe(0);

    await run('restore-store-photos');
    expect(await shown()).toEqual(before);
  });
});

describe('利用者の投稿を優先する', () => {
  it('同じ料理に投稿があれば、代表は利用者の投稿になる', async () => {
    const { restaurantId, photoId } = await shopWithPhoto();
    const photo = await api.db.dish_media.findUniqueOrThrow({
      where: { id: photoId },
    });
    const { userId } = createTestUser();
    await api.db.users.create({
      data: {
        id: userId,
        username: `u${userId.slice(0, 8)}`,
        preferred_locale: 'ja',
      },
    });
    const post = await api.db.dish_media.create({
      data: {
        dish_id: photo.dish_id,
        user_id: userId,
        media_type: 'image',
        media_path: photo.media_path,
        thumbnail_path: photo.thumbnail_path,
        media_processing_status: 'completed',
        thumbnail_processing_status: 'completed',
        created_at: new Date('2026-01-01'),
      },
    });
    const [first] = await inDetail(restaurantId);
    expect(first.dish_media).toMatchObject({
      id: post.id,
      isStorePhoto: false,
    });
  });

  it('店舗が写真を足しても、同じ店舗は 2 件並ばず、ほかの店舗の投稿も減らない', async () => {
    const shop = await shopWithPhoto();
    const { restaurantId } = shop;
    const { userId, posts } = await neighbours(shop, 4, 200);
    const own = await createPost(restaurantId, { userId, impressions: 200 });
    const expected = [own, ...posts].sort();
    for (let run = 0; run < 20; run += 1)
      expect(idsOf(await suggested(restaurantId)).sort()).toEqual(expected);
  });

  it('外部から取り込んだ写真しか無い料理では、店舗の写真 1 件だけが出る', async () => {
    const shop = await shopWithPhoto();
    const { restaurantId, photoId } = shop;
    const { posts } = await neighbours(shop, 2, 200);
    await createPost(restaurantId, { userId: null, impressions: 200 });
    for (let run = 0; run < 5; run += 1)
      expect(idsOf(await suggested(restaurantId)).sort()).toEqual(
        [photoId, ...posts].sort(),
      );
  });

  it('写真を 100 枚以上登録しても、ほかの店舗の投稿が候補から外れない', async () => {
    const shop = await shopWithPhoto();
    const { restaurantId, itemId, photoId } = shop;
    const { posts } = await neighbours(shop, 4, 50);
    const photo = await api.db.dish_media.findUniqueOrThrow({
      where: { id: photoId },
    });
    const extra = Array.from({ length: 110 }, () => randomUUID());
    await api.db.dish_media.createMany({
      data: extra.map((id) => ({ ...photo, id })),
    });
    await api.db.restaurant_menu_item_media.createMany({
      data: extra.map((id, index) => ({
        menu_item_id: itemId,
        dish_media_id: id,
        sort_order: index + 1,
        linked_by: randomUUID(),
      })),
    });
    const shown = idsOf(await suggested(restaurantId));
    expect(shown).toHaveLength(5);
    expect(shown).toEqual(expect.arrayContaining(posts));
  });
});

describe('料理カテゴリーは必須', () => {
  it('写真のある品目と、公開するメニューの品目には、料理カテゴリーが要る', async () => {
    const { store } = await openShop();
    const menuId = await newMenu(store);
    const refused = await addItem(store, menuId, {
      name: 'おまかせ',
      dishCategoryId: null,
      photos: [await uploaded(store)],
    });
    expect([refused.status, refused.code]).toEqual([
      422,
      'DISH_CATEGORY_REQUIRED',
    ]);

    const { data } = await addItem(store, menuId, {
      name: 'おまかせ',
      dishCategoryId: null,
    });
    const [item] = data.items;
    expect(item.dishCategory).toBeNull();
    const blocked = await publish(store, menuId);
    expect([blocked.status, blocked.code]).toEqual([
      422,
      'MENU_NEEDS_CATEGORY',
    ]);
    expect(blocked.body.details ?? blocked.body.error?.details).toMatchObject({
      itemIds: [item.id],
    });
    await setItem(store, item.id, { dishCategoryId: 'Q1' });
    expect((await publish(store, menuId)).status).toBe(200);

    // 公開した後に外すことも、選んでいない品目を足すこともできない
    expect((await setItem(store, item.id, { dishCategoryId: null })).code).toBe(
      'MENU_NEEDS_CATEGORY',
    );
    expect(
      (await addItem(store, menuId, { name: 'まかない', dishCategoryId: null }))
        .code,
    ).toBe('MENU_NEEDS_CATEGORY');
    // 編集前の値のまま
    const detail = await store.manager.call<MenuDetail>(
      'get',
      store.path(`/menus/${menuId}`),
    );
    expect(detail.data.items.map((row) => row.dishCategory?.id)).toEqual([
      'Q1',
    ]);
  });

  it('カテゴリーを変更すると、写真もその料理の提案に移る', async () => {
    const { store, itemId, photoId, restaurantId } = await shopWithPhoto();
    const { data } = await setItem(store, itemId, { dishCategoryId: 'Q2' });
    expect(data.items[0].photos.map((photo) => photo.id)).toEqual([photoId]);
    expect(await suggested(restaurantId, 'Q1')).toEqual([]);
    expect(idsOf(await suggested(restaurantId, 'Q2'))).toEqual([photoId]);
  });

  it('候補の検索は、一般向けの投稿と同じ結果を返す', async () => {
    const { store } = await openShop();
    const mine = await store.manager.call<DishCategoryChoice[]>(
      'get',
      store.path(`/dish-categories?q=${encodeURIComponent('からあげ')}`),
    );
    const general = await visitor()<
      { dishCategoryId: string; label: string }[]
    >(
      'get',
      `/v1/dish-category-variants?q=${encodeURIComponent('からあげ')}&lang=ja`,
    );
    expect(mine.data).toEqual([{ id: 'Q1', name: '唐揚げ' }]);
    expect(general.data.map((row) => row.dishCategoryId)).toEqual(['Q1']);
  });

  it('品目名から推定した候補を 1 件返し、推定できない名前では空にする', async () => {
    const { store } = await openShop();
    const suggestion = async (name: string) =>
      (
        await store.manager.call<DishCategoryChoice[]>(
          'get',
          store.path(
            `/dish-categories/suggestion?name=${encodeURIComponent(name)}`,
          ),
        )
      ).data;
    expect(await suggestion('若鶏の唐揚げ')).toEqual([
      { id: 'Q1', name: '唐揚げ' },
    ]);
    expect(await suggestion('本日のおすすめ')).toEqual([]);
  });
});

describe('写真の並べ替えと使い回し', () => {
  it('先頭にした写真が、店舗提案・店舗詳細・店舗の代表画像に出る', async () => {
    const { store, restaurantId } = await openShop();
    const menuId = await newMenu(store);
    const { data } = await addItem(store, menuId, {
      photos: [
        await uploaded(store),
        await uploaded(store),
        await uploaded(store),
      ],
    });
    const [item] = data.items;
    const ids = item.photos.map((photo) => photo.id);
    await publish(store, menuId);
    await runResizes();
    for (const first of ids) {
      const order = [first, ...ids.filter((id) => id !== first)];
      const { status } = await setItem(store, item.id, {
        photos: order.map((id) => ({ id })),
      });
      expect(status).toBe(200);
      const [detail, ...rest] = await inDetail(restaurantId);
      expect(rest).toEqual([]);
      expect({
        suggested: idsOf(await suggested(restaurantId)),
        detail: detail.dish_media.id,
        cover: await coverOf(restaurantId),
      }).toEqual({
        suggested: [first],
        detail: first,
        cover: fileOf(detail.dish_media.thumbnailImageUrl),
      });
    }
  });

  it('店舗詳細を 1 件ずつ読み込んでも、料理が抜けたり重なったりしない', async () => {
    const { store, restaurantId } = await openShop();
    const menuId = await newMenu(store);
    // 先頭の写真が使えない料理は、2 枚目が代表になる（並びの値が料理ごとに変わる）
    const first = await addItem(store, menuId, {
      photos: [await uploaded(store), await uploaded(store)],
    });
    await addItem(store, menuId, {
      name: '焼き鳥',
      dishCategoryId: 'Q2',
      photos: [await uploaded(store)],
    });
    await publish(store, menuId);
    await runResizes();
    await api.db.dish_media.update({
      where: { id: first.data.items[0].photos[0].id },
      data: { media_processing_status: 'failed' },
    });
    const dishes: string[] = [];
    let cursor = '';
    for (let page = 0; page < 5; page += 1) {
      const { data } = await visitor()<{
        data: DishMediaEntry[];
        nextCursor: string | null;
      }>(
        'get',
        `/v1/restaurants/${restaurantId}/dish-media?limit=1${cursor && `&cursor=${encodeURIComponent(cursor)}`}`,
      );
      dishes.push(...data.data.map((entry) => entry.dish.category_id));
      if (!data.nextCursor) break;
      cursor = data.nextCursor;
    }
    expect(dishes).toEqual(['Q2', 'Q1']);
  });

  it('送った順に並び、同じ写真の送り直しで増えない', async () => {
    const { store } = await openShop();
    const menuId = await newMenu(store);
    const inputs = [await uploaded(store), await uploaded(store)];
    const created = await addItem(store, menuId, { photos: inputs });
    const [item] = created.data.items;
    const [a, b] = item.photos.map((photo) => photo.id);
    const third = await uploaded(store);
    const swapped = await setItem(store, item.id, {
      photos: [{ id: b }, third, { id: a }],
    });
    const ids = swapped.data.items[0].photos.map((photo) => photo.id);
    expect([ids[0], ids[2]]).toEqual([b, a]);
    const again = await setItem(store, item.id, {
      photos: [{ id: b }, third, { id: a }],
    });
    expect(again.data.items[0].photos.map((photo) => photo.id)).toEqual(ids);
  });

  it('複製したメニューは同じ写真を使い、元のメニューから外しても残る', async () => {
    const { store, menuId, itemId, photoId, restaurantId } =
      await shopWithPhoto();
    const copyId = randomUUID();
    await store.manager.call('post', store.path(`/menus/${menuId}/copy`), {
      id: copyId,
      name: '改訂',
    });
    const copy = await store.manager.call<MenuDetail>(
      'get',
      store.path(`/menus/${copyId}`),
    );
    expect(copy.data.items[0].photos.map((photo) => photo.id)).toEqual([
      photoId,
    ]);
    await setItem(store, itemId, { photos: [] });
    expect(await suggested(restaurantId)).toEqual([]);
    expect((await publish(store, copyId)).status).toBe(200);
    expect(idsOf(await suggested(restaurantId))).toEqual([photoId]);
  });

  it('ほかの店舗の写真と、権限の無い人の登録は断る', async () => {
    const other = await shopWithPhoto();
    const { store } = await openShop();
    const menuId = await newMenu(store);
    const borrowed = await addItem(store, menuId, {
      photos: [{ id: other.photoId }],
    });
    expect(borrowed.status).toBe(404);
    const stolen = await addItem(store, menuId, {
      photos: [await uploaded(other.store)],
    });
    expect(stolen.code).toBe('IMAGE_UNREADABLE');
    expect((await upload(store, undefined, store.staff)).code).toBe(
      'PERMISSION_DENIED',
    );
    const text = await upload(store, Buffer.from('写真ではないファイル'));
    expect(text.code).toBe('IMAGE_UNREADABLE');
  });
});
