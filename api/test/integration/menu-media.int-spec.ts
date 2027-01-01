import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  DishCategoryChoice,
  ItemsResult,
  MenuMediaInput,
} from '@shared/contracts/menus';
import type { Page } from '@shared/contracts/common';
import type { OpsContent, OpsContentStop } from '@shared/contracts/ops';
import type { MenuVideoUpload } from '@shared/contracts/storeMedia';
import { addDays } from '@shared/domain/serviceDate';
import type {
  DishMediaEntry,
  QueryMeDishMapPinsResponse,
  QueryMyDishesResponse,
} from '@shared/v1/res';
import sharp = require('sharp');
import { TranscoderService } from '../../src/core/transcoder/transcoder.service';
import { stopStoreMedia } from '../../src/v1/dish-media/store-media-writes';
import { startTestApi, type Caller, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  addDishes,
  changeDish,
  createPost,
  createReader,
  createTestCategories,
  holdResizes,
  idsOf,
  jpeg,
  newDish,
  openShop as openShopOf,
  readDishes,
  readRestaurantMedia,
  readSuggested,
  type Shop,
  uploaded as uploadedOf,
  uploadPhoto,
  visitorOf,
} from './support/menu';
import {
  createTestRestaurant,
  passSecondFactor,
  setPageVisibility,
  type TestStore,
} from './support/store';
import { mp4Of } from './support/video';

/**
 * #2247 / #2246 料理に登録した写真・動画が、一般向けの画面に表示されるまで。
 * 登録 → 縮小・変換 → 公開 → 店舗提案と店舗詳細 → 非公開・売り切れ・削除 を、画面と同じ API だけで確かめる。
 */
let api: TestApi;
let resizes: ReturnType<typeof holdResizes>;

beforeAll(async () => {
  api = await startTestApi();
  resizes = holdResizes(api);
  await createTestCategories(api);
});
beforeEach(() => {
  resizes.queued.length = 0;
});
afterAll(() => api.close());

const openShop = () => openShopOf(api);
const uploaded = (store: TestStore) => uploadedOf(api, store);
const suggested = (restaurantId: string, categoryId?: string) =>
  readSuggested(api, restaurantId, categoryId);
const inDetail = (restaurantId: string) =>
  readRestaurantMedia(api, restaurantId);
const visitor = () => visitorOf(api);
const mediaIds = (item: ItemsResult['items'][number]) =>
  item.media.map((media) => media.id);
const setListed = ({ store, restaurantId }: Shop, isPublished: boolean) =>
  setPageVisibility(api, { storeId: store.storeId, restaurantId }, isPublished);
const day = (offset: number) =>
  addDays(new Date().toISOString().slice(0, 10), offset);

/** 写真を 1 枚登録した唐揚げを公開した店舗 */
async function shopWithPhoto() {
  const shop = await openShop();
  const { store } = shop;
  const item = await newDish(store, { media: [await uploaded(store)] });
  await resizes.run();
  return { ...shop, itemId: item.id, photoId: item.media[0].id };
}

const opened = async (id: string) =>
  (
    await visitor()<{ items: DishMediaEntry[]; notFound: string[] }>(
      'get',
      `/v1/dish-media?ids=${id}`,
    )
  ).data;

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

/** 写真のある店舗と同じ場所に、投稿が 1 件ずつある店舗を作る */
async function neighbours(shop: Shop, count: number, impressions: number) {
  const { userId } = await createReader(api);
  const { latitude, longitude } = await api.db.restaurants.findUniqueOrThrow({
    where: { id: shop.restaurantId },
    select: { latitude: true, longitude: true },
  });
  const posts: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const id = await createTestRestaurant(api, `近くの店舗 ${index}`);
    await api.db.$executeRaw`
      UPDATE restaurants SET latitude = ${latitude}, longitude = ${longitude} WHERE id = ${id}::uuid`;
    posts.push(await createPost(api, id, { userId, impressions }));
  }
  return { userId, posts };
}

describe('登録した写真を、一般向けの店舗提案に表示する', () => {
  it('縦長に切り抜いた複数の写真を、選択した料理の種類で登録し、公開と縮小の後に表示する', async () => {
    const { store, restaurantId } = await openShop();
    // 横長の写真を送っても 9:16 になる。左端を選ぶと、左端が残る
    const left = await sharp({
      create: { width: 3200, height: 1600, channels: 3, background: '#fff' },
    })
      .composite([{ input: await jpeg(1000, 1600, '#000'), left: 0, top: 0 }])
      .jpeg()
      .toBuffer();
    const first = await uploadPhoto(api, store, {
      body: left,
      query: '?x=0&y=50',
    });
    expect(first.status).toBe(201);
    expect(first.data.width / first.data.height).toBeCloseTo(9 / 16, 2);
    const preview = await api.caller()(
      'get',
      new URL(first.data.previewUrl).pathname,
    );
    expect(preview.status).toBe(200);
    const { channels } = await sharp(preview.body as Buffer).stats();
    expect(channels[0].mean).toBeLessThan(5);

    const item = await newDish(store, {
      media: [{ uploadPath: first.data.uploadPath }, await uploaded(store)],
      isPublished: false,
    });
    expect(item.media).toHaveLength(2);

    const rows = await api.db.dish_media.findMany({
      where: { id: { in: mediaIds(item) } },
      include: { dishes: true },
    });
    for (const row of rows)
      expect(row).toMatchObject({
        owner_store_id: store.storeId,
        user_id: null,
        media_type: 'image',
        dishes: { restaurant_id: restaurantId, category_id: 'Q1' },
      });

    // 公開する前は表示しない
    await resizes.run();
    expect(await suggested(restaurantId)).toEqual([]);
    await changeDish(store, item.id, { isPublished: true });

    const [entry, ...rest] = await suggested(restaurantId);
    expect(rest).toEqual([]); // 1 店舗から 1 件
    expect(mediaIds(item)).toContain(entry.dish_media.id);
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

    // 店舗詳細の «この店の料理» と、公開済みのアプリが使用する一覧にも表示する
    const { cards } = await readDishes(api, restaurantId);
    expect(cards).toMatchObject([
      {
        type: 'registered',
        name: '鶏の唐揚げ',
        mediaCount: 2,
        cover: { dishMediaId: item.media[0].id, origin: 'store' },
      },
    ]);
    expect(await inDetail(restaurantId)).toHaveLength(1);
  });

  it('縮小が終わるまでは、公開中でも表示しない', async () => {
    const { store, restaurantId } = await openShop();
    await newDish(store, { media: [await uploaded(store)] });
    expect(await suggested(restaurantId)).toEqual([]);
    expect(resizes.queued.map((task) => [task.column, task.size])).toEqual([
      ['media_path', 1024],
      ['thumbnail_path', 256],
    ]);
    await resizes.run();
    expect(await suggested(restaurantId)).toHaveLength(1);
  });
});

describe('提供していない料理の写真は表示しない', () => {
  /** 操作の名前・掲載をやめる操作・元に戻す操作 */
  type Case = [string, () => Promise<unknown>, () => Promise<unknown>];
  const unlisted = (shop: Shop, itemId: string): Case[] => {
    const set = (changes: object) => () =>
      changeDish(shop.store, itemId, changes);
    return [
      ['非公開', set({ isPublished: false }), set({ isPublished: true })],
      [
        '削除',
        set({ isDeleted: true }),
        set({ isDeleted: false, isPublished: true }),
      ],
      ['掲載の停止', () => setListed(shop, false), () => setListed(shop, true)],
      [
        '掲載期間の開始前',
        set({ listedFrom: day(3) }),
        set({ listedFrom: null }),
      ],
      [
        '掲載期間の終了後',
        set({ listedUntil: day(-3) }),
        set({ listedUntil: null }),
      ],
    ];
  };

  it('売り切れ・非公開・削除・掲載の停止・掲載期間の外では表示せず、元に戻すと表示する', async () => {
    const shop = await shopWithPhoto();
    const { store, restaurantId, itemId, photoId } = shop;
    const stock = (state: string) =>
      store.manager.call('post', store.path('/menu-items/stock'), {
        itemIds: [itemId],
        state,
      });
    const cases: Case[] = [
      ['売り切れ', () => stock('today'), () => stock('available')],
      ...unlisted(shop, itemId),
    ];
    for (const [name, stop, resume] of cases) {
      await stop();
      expect([name, idsOf(await suggested(restaurantId))]).toEqual([name, []]);
      expect([name, idsOf(await inDetail(restaurantId))]).toEqual([name, []]);
      // 売り切れの間も、保存した写真と共有したリンクは表示できる
      const { items, notFound } = await opened(photoId);
      expect([name, items.length, notFound.length]).toEqual(
        name === '売り切れ' ? [name, 1, 0] : [name, 0, 1],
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
    const { restaurantId, itemId, photoId } = shop;
    const { dish_id: dishId } = await api.db.dish_media.findUniqueOrThrow({
      where: { id: photoId },
    });
    // 保存した人と、写真を見て «食べた» を記録した人
    const saver = await createReader(api);
    const eater = await createReader(api);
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
    for (const [name, stop, resume] of unlisted(shop, itemId)) {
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
    await changeDish(store, itemId, { isPublished: false });
    expect(await image()).toBe('/og/ja-JP.jpg');
    await changeDish(store, itemId, { isPublished: true });
    expect(await image()).toBe(original);
    await setListed(shop, false);
    expect(await image()).toBe('/og/ja-JP.jpg');
  });

  it('料理から外した写真は、保存した人には «削除された投稿» と表示される', async () => {
    const { store, itemId, photoId, restaurantId } = await shopWithPhoto();
    const { data } = await changeDish(store, itemId, { media: [] });
    expect(data.items[0].media).toEqual([]);
    expect(await suggested(restaurantId)).toEqual([]);
    const row = await api.db.dish_media.findUniqueOrThrow({
      where: { id: photoId },
    });
    expect(row.deleted_at).not.toBeNull();

    // «元に戻す» で、同じ写真として戻る
    await changeDish(store, itemId, { media: [{ id: photoId }] });
    expect(idsOf(await suggested(restaurantId))).toEqual([photoId]);
  });
});

async function createOperator(): Promise<Caller> {
  const user = createTestUser();
  await api.db.operators.create({
    data: { user_id: user.userId, role: 'support' },
  });
  await passSecondFactor(api, user);
  return api.caller({ authorization: `Bearer ${user.token}` });
}

describe('運営の審査', () => {
  it('料理の写真も審査の一覧に含め、掲載を停止すると一般向けに表示しない。店舗は同じ写真を再び登録できない', async () => {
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
    const again = await changeDish(store, itemId, { media: [{ id: photoId }] });
    expect(again.status).toBe(404);
  });

  it('停止した写真は、同じ画像の再送でも、別の料理の複製からも、再び掲載できない', async () => {
    const { store, restaurantId } = await openShop();
    const input = await uploaded(store);
    const item = await newDish(store, { media: [input] });
    const [photo] = item.media;
    // 種類の違う料理が同じ写真を使うと、写真は料理の種類ごとの行になる
    const other = await newDish(store, {
      name: '焼き鳥',
      dishCategoryId: 'Q2',
      media: [{ id: photo.id }],
    });
    const [copy] = other.media;
    expect(copy.id).not.toBe(photo.id);
    await resizes.run();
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

    const attempts: [string, MenuMediaInput[]][] = [
      ['同じ画像の再送', [input]],
      ['停止した写真', [{ id: photo.id }]],
      ['複製した写真', [{ id: copy.id }]],
    ];
    for (const [name, media] of attempts) {
      const replied = await changeDish(store, item.id, { media });
      expect([name, replied.status]).toEqual([name, 404]);
      const added = await addDishes(store, [
        { name: '新しい料理', dishCategoryId: 'Q2', media },
      ]);
      expect([name, added.status]).toEqual([name, 404]);
    }
    expect(await suggested(restaurantId, 'Q1')).toEqual([]);
    expect(await suggested(restaurantId, 'Q2')).toEqual([]);
    // 停止していない写真は、これまでどおり登録できる
    const fresh = await changeDish(store, item.id, {
      media: [await uploaded(store)],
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
    const { store, restaurantId, photoId } = shop;
    const add = async () => newDish(store, { media: [await uploaded(store)] });
    const [stopped, removed] = [await add(), await add()];
    await resizes.run();
    await stopStoreMedia(api.db, stopped.media[0].id, {});
    await changeDish(store, removed.id, { media: [] });
    const { userId } = await createReader(api);
    const postId = await createPost(api, restaurantId, { userId });
    const photoIds = [photoId, stopped.media[0].id, removed.media[0].id];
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
    const own = await createPost(api, restaurantId, {
      userId,
      impressions: 200,
    });
    const expected = [own, ...posts].sort();
    for (let run = 0; run < 20; run += 1)
      expect(idsOf(await suggested(restaurantId)).sort()).toEqual(expected);
  });

  it('外部から取り込んだ写真しか無い料理では、店舗の写真 1 件だけが出る', async () => {
    const shop = await shopWithPhoto();
    const { restaurantId, photoId } = shop;
    const { posts } = await neighbours(shop, 2, 200);
    await createPost(api, restaurantId, { userId: null, impressions: 200 });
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
        kind: 'photo',
        sort_order: index + 1,
        linked_by: randomUUID(),
      })),
    });
    const shown = idsOf(await suggested(restaurantId));
    expect(shown).toHaveLength(5);
    expect(shown).toEqual(expect.arrayContaining(posts));
  });
});

describe('料理の種類', () => {
  it('写真の登録には、料理の種類が必要', async () => {
    const { store } = await openShop();
    const refused = await addDishes(store, [
      {
        name: 'おまかせ',
        dishCategoryId: null,
        isPublished: false,
        media: [await uploaded(store)],
      },
    ]);
    expect([refused.status, refused.code]).toEqual([
      422,
      'DISH_CATEGORY_REQUIRED',
    ]);
  });

  it('種類を変更すると、写真もその種類の店舗提案に移る', async () => {
    const { store, itemId, photoId, restaurantId } = await shopWithPhoto();
    const { data } = await changeDish(store, itemId, { dishCategoryId: 'Q2' });
    expect(mediaIds(data.items[0])).toEqual([photoId]);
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
});

describe('写真の並べ替えと複製', () => {
  it('先頭の写真を、店舗提案・店舗詳細・店舗の代表画像に表示する', async () => {
    const { store, restaurantId } = await openShop();
    const item = await newDish(store, {
      media: [
        await uploaded(store),
        await uploaded(store),
        await uploaded(store),
      ],
    });
    const ids = mediaIds(item);
    await resizes.run();
    for (const first of ids) {
      const order = [first, ...ids.filter((id) => id !== first)];
      const { status } = await changeDish(store, item.id, {
        media: order.map((id) => ({ id })),
      });
      expect(status).toBe(200);
      const [detail, ...rest] = await inDetail(restaurantId);
      expect(rest).toEqual([]);
      expect({
        suggested: idsOf(await suggested(restaurantId)),
        detail: detail.dish_media.id,
        dishes: (await readDishes(api, restaurantId)).cards.map(
          (card) => card.cover.dishMediaId,
        ),
        cover: await coverOf(restaurantId),
      }).toEqual({
        suggested: [first],
        detail: first,
        dishes: [first],
        cover: fileOf(detail.dish_media.thumbnailImageUrl),
      });
    }
  });

  it('店舗詳細を 1 件ずつ読み込んでも、料理が抜けたり重なったりしない', async () => {
    const { store, restaurantId } = await openShop();
    // 先頭の写真を表示できない料理は、2 枚目が代表になる（並びの値が料理ごとに変わる）
    const first = await newDish(store, {
      media: [await uploaded(store), await uploaded(store)],
    });
    await newDish(store, {
      name: '焼き鳥',
      dishCategoryId: 'Q2',
      media: [await uploaded(store)],
    });
    await resizes.run();
    await api.db.dish_media.update({
      where: { id: first.media[0].id },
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

  it('送信した順に並び、同じ写真を再送しても増えない', async () => {
    const { store } = await openShop();
    const item = await newDish(store, {
      media: [await uploaded(store), await uploaded(store)],
    });
    const [a, b] = mediaIds(item);
    const third = await uploaded(store);
    const swapped = await changeDish(store, item.id, {
      media: [{ id: b }, third, { id: a }],
    });
    const ids = mediaIds(swapped.data.items[0]);
    expect([ids[0], ids[2]]).toEqual([b, a]);
    const again = await changeDish(store, item.id, {
      media: [{ id: b }, third, { id: a }],
    });
    expect(mediaIds(again.data.items[0])).toEqual(ids);
  });

  it('複製した料理は同じ写真を使い、元の料理から外しても残る', async () => {
    const { store, itemId, photoId, restaurantId } = await shopWithPhoto();
    const copyId = randomUUID();
    const copy = await store.manager.call<ItemsResult>(
      'post',
      store.path('/menu-items/copy'),
      { items: [{ sourceId: itemId, id: copyId }] },
    );
    expect(mediaIds(copy.data.items[0])).toEqual([photoId]);
    await changeDish(store, itemId, { media: [] });
    expect(await suggested(restaurantId)).toEqual([]);
    await changeDish(store, copyId, { isPublished: true });
    expect(idsOf(await suggested(restaurantId))).toEqual([photoId]);
  });

  it('ほかの店舗の写真と、権限の無い担当者の登録を拒否する', async () => {
    const other = await shopWithPhoto();
    const { store } = await openShop();
    const borrowed = await addDishes(store, [
      { media: [{ id: other.photoId }] },
    ]);
    expect(borrowed.status).toBe(404);
    const stolen = await addDishes(store, [
      { media: [await uploaded(other.store)] },
    ]);
    expect(stolen.code).toBe('IMAGE_UNREADABLE');
    const refused = await uploadPhoto(api, store, { user: store.staff });
    expect(refused.code).toBe('PERMISSION_DENIED');
    const text = await uploadPhoto(api, store, {
      body: Buffer.from('写真ではないファイル'),
    });
    expect(text.code).toBe('IMAGE_UNREADABLE');
  });
});

describe('動画の登録', () => {
  const prepare = (store: TestStore, user = store.manager) =>
    user.call<MenuVideoUpload>('post', store.path('/media/menu-videos'), {
      contentType: 'video/mp4',
      byteSize: 1_000,
    });
  /** 送信先の発行 → 送信。表紙の画像と一緒に、料理の登録に渡す値を返す */
  async function sendVideo(store: TestStore, body: Buffer) {
    const { status, data } = await prepare(store);
    expect(status).toBe(201);
    const url = `${api.origin}${new URL(data.uploadUrl).pathname}`;
    const sent = await fetch(url, {
      method: 'PUT',
      headers: { 'content-type': 'video/mp4' },
      body: new Uint8Array(body),
    });
    expect(sent.status).toBe(200);
    return { videoPath: data.videoPath, ...(await cover(store)) };
  }
  const cover = async (store: TestStore) =>
    (await uploaded(store)) as { uploadPath: string };
  const complete = (id: string) =>
    api.db.dish_media.update({
      where: { id },
      data: { media_processing_status: 'completed' },
    });
  let transcode: jest.SpyInstance;
  beforeEach(() => {
    transcode = jest
      .spyOn(TranscoderService.prototype, 'createTranscodeJob')
      .mockResolvedValue('job');
  });
  afterEach(() => transcode.mockRestore());

  it('写真と一緒に登録でき、変換が完了するまで一般向けに表示しない', async () => {
    const { store, restaurantId } = await openShop();
    const input = await sendVideo(store, mp4Of(95));
    const item = await newDish(store, {
      media: [input, await uploaded(store)],
    });
    const [video, photo] = item.media;
    expect(video).toMatchObject({
      kind: 'video',
      video: { status: 'processing', durationMs: 95_000 },
    });
    expect(photo.kind).toBe('photo');
    expect(transcode).toHaveBeenCalledTimes(1);
    expect(transcode.mock.calls[0][0]).toMatchObject({
      inputUri: `gs://unused/${input.videoPath}`,
      labels: { table_name: 'dish_media', record_id: video.id },
    });
    await resizes.run();
    const covers = async () =>
      (await readDishes(api, restaurantId)).cards.map((card) => [
        card.cover.dishMediaId,
        card.cover.isVideo,
        card.mediaCount,
      ]);
    expect(await covers()).toEqual([[photo.id, false, 1]]);
    await complete(video.id);
    expect(await covers()).toEqual([[video.id, true, 2]]);
    expect(await inDetail(restaurantId)).toMatchObject([
      { dish_media: { id: video.id, media_type: 'video' } },
    ]);

    // 並べ替えと、ほかの項目の変更では、変換をやり直さない
    await changeDish(store, item.id, {
      media: [{ id: photo.id }, { id: video.id }],
    });
    expect(transcode).toHaveBeenCalledTimes(1);
  });

  it('動画は 1 品に 1 本。120 秒を超える動画・動画ではないファイル・送信していない動画を拒否する', async () => {
    const { store } = await openShop();
    const first = await sendVideo(store, mp4Of(10));
    const second = await sendVideo(store, mp4Of(10));
    const reasonOf = async (media: readonly object[]) => {
      const { status, code, body } = await addDishes(store, [{ media }]);
      return [status, code, body.details?.reason];
    };
    expect((await addDishes(store, [{ media: [first, second] }])).code).toBe(
      'VALIDATION_ERROR',
    );
    for (const [reason, media] of [
      ['too_long', await sendVideo(store, mp4Of(121))],
      ['unsupported', await sendVideo(store, mp4Of(10, 'soun'))],
      ['unsupported', await sendVideo(store, Buffer.from('文章のファイル'))],
      [
        'not_found',
        {
          videoPath: (await prepare(store)).data.videoPath,
          ...(await cover(store)),
        },
      ],
    ] as const)
      expect(await reasonOf([media])).toEqual([
        422,
        'MENU_VIDEO_INVALID',
        reason,
      ]);

    const item = await newDish(store, { media: [first] });
    const added = await changeDish(store, item.id, {
      media: [{ id: item.media[0].id }, second],
    });
    expect([added.code, added.body.details?.reason]).toEqual([
      'MENU_VIDEO_INVALID',
      'too_many',
    ]);
  });

  it('ほかの店舗が送信した動画と、権限の無い担当者の登録を拒否する', async () => {
    const [mine, other] = [await openShop(), await openShop()];
    const video = await sendVideo(other.store, mp4Of(10));
    const stolen = await addDishes(mine.store, [{ media: [video] }]);
    expect(stolen.code).toBe('MENU_VIDEO_INVALID');
    expect((await prepare(mine.store, mine.store.staff)).code).toBe(
      'PERMISSION_DENIED',
    );
    const large = await mine.store.manager.call(
      'post',
      mine.store.path('/media/menu-videos'),
      { contentType: 'video/mp4', byteSize: 501 * 1024 * 1024 },
    );
    expect(large.code).toBe('VALIDATION_ERROR');
  });

  it('変換を開始できない動画は «失敗» とし、同じ動画を登録し直すと再び変換する', async () => {
    const { store } = await openShop();
    const input = await sendVideo(store, mp4Of(10));
    transcode.mockRejectedValueOnce(new Error('unavailable'));
    const item = await newDish(store, { media: [input] });
    expect(item.media[0].video?.status).toBe('failed');
    const { data } = await changeDish(store, item.id, { media: [input] });
    expect(data.items[0].media).toMatchObject([
      { id: item.media[0].id, video: { status: 'processing' } },
    ]);
    expect(transcode).toHaveBeenCalledTimes(2);
  });

  describe('運営が停止したファイル', () => {
    /** 送信した表紙と動画を、公開中の料理に登録する。変換は完了したことにする */
    async function dishWithVideo(shop: Shop, item: object = {}) {
      const input = await sendVideo(shop.store, mp4Of(10));
      const dish = await newDish(shop.store, { media: [input], ...item });
      const [{ id }] = dish.media;
      await resizes.run();
      await complete(id);
      return { itemId: dish.id, id, ...input };
    }
    const stop = async (operator: Caller, id: string) => {
      const { status } = await operator(
        'post',
        `/v1/admin/contents/menu_photo/${id}/unpublish`,
        { reason: '使用の許諾が無い画像のため' },
      );
      expect(status).toBe(204);
    };
    const stopsOf = async (operator: Caller, { restaurantId }: Shop) => {
      const { data } = await operator<Page<OpsContentStop>>(
        'get',
        '/v1/admin/content-stops',
      );
      const mine = await api.db.restaurant_media_stops.findMany({
        where: { restaurant_id: restaurantId },
      });
      return data.items.filter(({ id }) => mine.some((row) => row.id === id));
    };
    const lift = async (operator: Caller, { id }: OpsContentStop) => {
      const { status } = await operator(
        'delete',
        `/v1/admin/content-stops/${id}`,
      );
      expect(status).toBe(204);
    };
    /** 渡した素材を、既存の料理と新しい料理に登録した結果 */
    const attempts = async (
      { store }: Shop,
      itemId: string,
      media: MenuMediaInput,
    ) => [
      (await changeDish(store, itemId, { media: [media] })).status,
      (await addDishes(store, [{ dishCategoryId: 'Q2', media: [media] }]))
        .status,
    ];
    /** 一般向けの画面に出る、店舗の素材のファイル */
    async function shownFiles({ restaurantId }: Shop): Promise<string[]> {
      const { cards } = await readDishes(api, restaurantId);
      const ids = [
        ...cards.map((card) => card.cover.dishMediaId),
        ...idsOf(await inDetail(restaurantId)),
        ...idsOf(await suggested(restaurantId, 'Q1')),
        ...idsOf(await suggested(restaurantId, 'Q2')),
      ];
      const rows = await api.db.dish_media.findMany({
        where: { id: { in: ids } },
      });
      return [
        ...new Set(
          rows.flatMap((row) => [row.media_path ?? '', row.thumbnail_path]),
        ),
      ].sort();
    }

    it('停止した写真は、動画の表紙としても登録できない。表紙に使用中の動画も同時に外れ、別の表紙なら登録し直せる (番号 114・115)', async () => {
      const shop = await openShop();
      const { store } = shop;
      const operator = await createOperator();
      const video = await dishWithVideo(shop, { dishCategoryId: 'Q2' });
      const { uploadPath, videoPath } = video;
      const photo = await newDish(store, { media: [{ uploadPath }] });
      await resizes.run();
      expect(await shownFiles(shop)).toEqual([uploadPath, videoPath].sort());

      await stop(operator, photo.media[0].id);
      expect(await shownFiles(shop)).toEqual([]);
      expect(await coverOf(shop.restaurantId)).toBeNull();
      const other = await sendVideo(store, mp4Of(10));
      for (const media of [
        { uploadPath },
        { videoPath: other.videoPath, uploadPath },
        { videoPath, uploadPath },
        { id: video.id },
      ])
        expect([media, await attempts(shop, photo.id, media)]).toEqual([
          media,
          [404, 404],
        ]);

      // 動画のファイルは停止していない。前の表紙は使わない
      const next = await cover(store);
      const { status, data } = await changeDish(store, video.itemId, {
        media: [{ videoPath, ...next }],
      });
      expect(status).toBe(200);
      await resizes.run();
      await complete(data.items[0].media[0].id);
      expect(await shownFiles(shop)).toEqual(
        [next.uploadPath, videoPath].sort(),
      );

      const [first, ...others] = await stopsOf(operator, shop);
      expect(others).toEqual([]);
      expect(first).toMatchObject({ isVideo: false, fileUrl: first.imageUrl });
      expect(fileOf(first.fileUrl)).toContain(uploadPath.split('/').at(-1));
      await lift(operator, first);
      expect(await attempts(shop, photo.id, { uploadPath })).toEqual([
        200, 201,
      ]);
    });

    it('停止した動画の表紙は、写真としても、別の動画の表紙としても登録できない。解除すると、動画と表紙の両方を登録し直せる (番号 114・115)', async () => {
      const shop = await openShop();
      const { store } = shop;
      const operator = await createOperator();
      const video = await dishWithVideo(shop);
      const { uploadPath, videoPath } = video;
      const other = await sendVideo(store, mp4Of(10));
      const sharing = await newDish(store, {
        dishCategoryId: 'Q2',
        media: [{ videoPath: other.videoPath, uploadPath }],
      });
      await resizes.run();
      await complete(sharing.media[0].id);

      await stop(operator, video.id);
      expect(await shownFiles(shop)).toEqual([]);
      for (const media of [
        { uploadPath },
        { videoPath: other.videoPath, uploadPath },
        { videoPath, ...(await cover(store)) },
        { id: sharing.media[0].id },
      ])
        expect([media, await attempts(shop, video.itemId, media)]).toEqual([
          media,
          [404, 404],
        ]);

      // 停止の操作 1 回を 1 件で示し、1 回の操作で解除する
      const [listed, ...others] = await stopsOf(operator, shop);
      expect(others).toEqual([]);
      expect(fileOf(listed.imageUrl)).toContain(uploadPath.split('/').at(-1));
      // 表紙の画像ではなく、停止した動画を開ける
      expect(listed).toMatchObject({ kind: 'menu_photo', isVideo: true });
      expect(fileOf(listed.fileUrl)).toContain(videoPath.split('/').at(-1));
      await lift(operator, listed);
      expect(await stopsOf(operator, shop)).toEqual([]);
      for (const media of [{ uploadPath }, { videoPath, uploadPath }])
        expect([media, await attempts(shop, video.itemId, media)]).toEqual([
          media,
          [200, 201],
        ]);
    });

    it('写真を先に停止し、同じ写真を表紙に使う動画を後で停止した場合は、解除した対象だけを登録し直せる', async () => {
      const shop = await openShop();
      const operator = await createOperator();
      const video = await dishWithVideo(shop, { dishCategoryId: 'Q2' });
      const { uploadPath, videoPath } = video;
      const photo = await newDish(shop.store, { media: [{ uploadPath }] });
      await stop(operator, photo.media[0].id);
      const { data } = await changeDish(shop.store, video.itemId, {
        media: [{ videoPath, ...(await cover(shop.store)) }],
      });
      await stop(operator, data.items[0].media[0].id);
      const [last, first] = await stopsOf(operator, shop);
      await lift(operator, last);
      expect(await attempts(shop, photo.id, { uploadPath })).toEqual([
        404, 404,
      ]);
      await lift(operator, first);
      expect(await attempts(shop, photo.id, { uploadPath })).toEqual([
        200, 201,
      ]);
    });
  });
});
