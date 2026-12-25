import { randomUUID } from 'node:crypto';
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
import type { DishMediaEntry, SearchDishMediaResponse } from '@shared/v1/res';
import sharp = require('sharp');
import { CloudTasksService } from '../../src/core/cloud-tasks/cloud-tasks.service';
import { ResizeImageService } from '../../src/internal/resize-image/resize-image.service';
import { startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  createTestRestaurant,
  createTestStore,
  passSecondFactor,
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
  api.db.restaurant_profiles.upsert({
    where: {
      restaurant_id_owner_store_id: {
        restaurant_id: restaurantId,
        owner_store_id: store.storeId,
      },
    },
    create: {
      restaurant_id: restaurantId,
      owner_store_id: store.storeId,
      is_published: isPublished,
      updated_by: randomUUID(),
    },
    update: { is_published: isPublished },
  });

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
  it('品切れ・非表示・メニューの非公開・掲載の停止・品目の削除で消え、戻すと出る', async () => {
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

  it('掲載期間の外のメニューの写真は、提案に出ない', async () => {
    const { restaurantId, menuId } = await shopWithPhoto();
    const today = new Date().toISOString().slice(0, 10);
    await api.db.restaurant_menus.update({
      where: { id: menuId },
      data: { valid_from: new Date(addDays(today, 3)) },
    });
    expect(await suggested(restaurantId)).toEqual([]);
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
  it('料理の写真も審査の一覧に出て、掲載を停止すると一般向けから消える。店舗は同じ写真を戻せない', async () => {
    const { store, restaurantId, itemId, photoId } = await shopWithPhoto();
    const user = createTestUser();
    await api.db.operators.create({
      data: { user_id: user.userId, role: 'support' },
    });
    await passSecondFactor(api, user);
    const operator = api.caller({ authorization: `Bearer ${user.token}` });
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
