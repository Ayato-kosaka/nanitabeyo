import { randomUUID } from 'node:crypto';
import type { DishCardMedia } from '@shared/contracts/dishes';
import type {
  ItemPostCounts,
  ItemPosts,
  ItemsResult,
} from '@shared/contracts/menus';
import type { StorePage } from '@shared/contracts/stores';
import type { Tx } from '../../src/core/business';
import { registerPost } from '../../src/v1/business/content/store-posts';
import { lockActiveStore } from '../../src/v1/business/stores/store-lock';
import { countPublishedMenuPhotos } from '../../src/v1/dish-media/store-media';
import {
  lockPosts,
  lockStoreMedia,
  stopStoreMedia,
} from '../../src/v1/dish-media/store-media-writes';
import { startTestApi, type Reply, type TestApi } from './support/api';
import {
  changeDish,
  createPost,
  createReader,
  createTestCategories,
  dishNames,
  holdResizes,
  idsOf,
  newDish,
  openShop as openShopOf,
  readCatalog,
  readDishes,
  readRestaurantMedia,
  readSuggested,
  type Shop,
  uploaded,
  visitorOf,
} from './support/menu';
import { inOrder } from './support/race';
import {
  createTestRestaurant,
  passSecondFactor,
  setPageVisibility,
} from './support/store';

/**
 * #2377 品目の料理の種類・削除・複製・売り切れと、写真・SNS の投稿の表示。
 * 試験の名前の番号は、設計で確かめた場面の番号。店舗の操作は画面と同じ API で行い、一般向けの画面の API で結果を確かめる。
 */
let api: TestApi;
let resizes: ReturnType<typeof holdResizes>;
beforeAll(async () => {
  api = await startTestApi();
  resizes = holdResizes(api);
  await createTestCategories(api);
  await api.db.$executeRaw`
    INSERT INTO dish_categories (id, label_en, labels, image_url, tags)
    VALUES ('Q4', 'Udon', '{"ja":"うどん"}', '', '{}'), ('Q5', 'Soba', '{"ja":"そば"}', '', '{}')`;
});
beforeEach(() => {
  resizes.queued.length = 0;
});
afterAll(() => api.close());

const openShop = () => openShopOf(api);
const PROVIDER = 'youtube';
const SAME = { provider: PROVIDER, url: 'https://example.com/post' };

/** 店舗が追加した SNS の投稿 */
const addPost = (
  shop: Shop,
  id: string,
  { itemId = null, categoryId = 'Q1' }: PostTarget = {},
): Promise<string> =>
  api.db.$transaction(async (tx) => {
    const store = await lockActiveStore(tx, shop.store.storeId);
    await lockPosts(tx, shop.restaurantId, [id]);
    const registrant = {
      ...store,
      restaurantId: shop.restaurantId,
      personId: shop.store.manager.userId,
    };
    const { dishMediaId } = await registerPost(
      tx,
      registrant,
      { ...SAME, id },
      { categoryId, itemId },
    );
    return dishMediaId;
  });
type PostTarget = { itemId?: string | null; categoryId?: string };

/** 利用者が登録した SNS の投稿 */
async function addGuestPost(
  { restaurantId }: Shop,
  id: string,
  categoryId = 'Q1',
): Promise<string> {
  const { userId } = await createReader(api);
  const postId = await createPost(api, restaurantId, { userId, categoryId });
  const { dish_id } = await api.db.dish_media.update({
    where: { id: postId },
    data: { render_type: 'external_embed', media_path: null },
  });
  await api.db.dish_media_external_embeddings.create({
    data: {
      dish_media_id: postId,
      dish_id,
      provider: PROVIDER,
      external_content_id: id,
      canonical_url: SAME.url,
    },
  });
  return postId;
}

/** «食べたい» に保存する */
async function save(dishMediaId: string): Promise<void> {
  const { userId } = await createReader(api);
  await api.db.reactions.create({
    data: {
      user_id: userId,
      target_type: 'dish_media',
      target_id: dishMediaId,
      action_type: 'save',
      created_at: new Date(),
      created_version: 'test',
      lock_no: 0,
    },
  });
}

/** 一般向けの店舗詳細に出る写真・投稿。[料理の種類, 品目名（無ければ null）, 出所, 写真のファイルか投稿の ID] */
async function shown(restaurantId: string) {
  const visitor = visitorOf(api);
  const { cards } = await readDishes(api, restaurantId);
  const rows: [string, string | null, string, string][] = [];
  for (const card of cards) {
    const { data } = await visitor<DishCardMedia>(
      'get',
      `/v1/restaurants/${restaurantId}/dishes/${card.id}/media`,
    );
    for (const { origin, entry } of data.items)
      rows.push([
        card.dishCategoryId,
        card.type === 'registered' ? card.name : null,
        origin,
        await keyOf(entry.dish_media.id),
      ]);
  }
  return rows.sort((a, b) => (a.join() < b.join() ? -1 : 1));
}
async function keyOf(id: string): Promise<string> {
  const { media_path, dish_media_external_embeddings: post } =
    await api.db.dish_media.findUniqueOrThrow({
      where: { id },
      include: { dish_media_external_embeddings: true },
    });
  return post?.external_content_id ?? (media_path as string);
}

/** 写真を 1 枚登録した、公開中の品目 */
async function dishWithPhoto(shop: Shop, item: object = {}) {
  const photo = await uploaded(api, shop.store);
  const dish = await newDish(shop.store, { media: [photo], ...item });
  await resizes.run();
  return { id: dish.id, photo: (photo as { uploadPath: string }).uploadPath };
}
const change = async (shop: Shop, id: string, set: object) => {
  const reply = await changeDish(shop.store, id, set);
  expect([reply.status, reply.status === 200 ? null : reply.body]).toEqual([
    200,
    null,
  ]);
  await resizes.run();
  return reply.data;
};
const copy = ({ store }: Shop, sourceId: string, id: string) =>
  store.manager.call<ItemsResult>('post', store.path('/menu-items/copy'), {
    items: [{ sourceId, id }],
  });
const postOf = ({ store }: Shop, itemId: string, postId: string) =>
  store.path(`/menu-items/${itemId}/posts/${postId}`);
const attach = (shop: Shop, itemId: string, postId: string) =>
  shop.store.manager.call('put', postOf(shop, itemId, postId));
const detach = async (shop: Shop, itemId: string, postId: string) => {
  const reply = await shop.store.manager.call(
    'delete',
    postOf(shop, itemId, postId),
  );
  expect(reply.status).toBe(204);
};
const countsOf = async (shop: Shop, itemId: string) =>
  (
    await shop.store.manager.call<ItemPostCounts>(
      'get',
      postOf(shop, itemId, 'counts'),
    )
  ).data;
const stop = (id: string) =>
  api.db.$transaction((tx) => stopStoreMedia(tx, id, { reason: '試験' }));
const linksOf = (dishMediaId: string) =>
  api.db.restaurant_menu_item_media.count({
    where: { dish_media_id: dishMediaId },
  });

describe('料理の種類を変える', () => {
  it('店舗の写真と、店舗が追加した投稿を移す。利用者の投稿は元の料理に残し、保存した利用者がいる投稿も移す (番号 397)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop, { name: '鶏' });
    const added = await addPost(shop, 'added', { itemId: dish.id });
    await save(added);
    const guest = await addGuestPost(shop, 'guest');
    expect((await attach(shop, dish.id, guest)).status).toBe(204);
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q1', '鶏', 'added', 'added'],
      ['Q1', '鶏', 'guest', 'guest'],
      ['Q1', '鶏', 'store', dish.photo],
    ]);
    const { keptPostCount } = await change(shop, dish.id, {
      dishCategoryId: 'Q2',
    });
    expect(keptPostCount).toBeUndefined();
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q1', null, 'guest', 'guest'],
      ['Q2', '鶏', 'added', 'added'],
      ['Q2', '鶏', 'store', dish.photo],
    ]);
    // 行を移すため、保存した利用者の一覧にも残る
    expect(
      await api.db.dish_media.findUniqueOrThrow({
        where: { id: added },
        select: { deleted_at: true, added_by_store_id: true },
      }),
    ).toEqual({ deleted_at: null, added_by_store_id: shop.store.storeId });
  });

  it('変更の前に、残るものと移るものの件数を返す。変更した結果と一致し、退会した利用者と、ほかの料理の分は数えない (#2378)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop, { name: '鶏' });
    const other = await newDish(shop.store, { name: 'ほかの鶏' });
    const photo = await api.db.dish_media.findFirstOrThrow({
      where: { media_path: dish.photo },
    });
    // 移る: 写真、追加した投稿 3 件
    const added = await addPost(shop, 'added', { itemId: dish.id });
    await addPost(shop, 'added-2', { itemId: dish.id });
    // ほかの料理でも使用している投稿は複製するため、元の行は移らない
    const shared = await addPost(shop, 'shared', { itemId: dish.id });
    expect((await attach(shop, other.id, shared)).status).toBe(204);
    // 残る: お客様の投稿 2 件と、付いているレビュー 1 件
    const guests = [
      await addGuestPost(shop, 'guest'),
      await addGuestPost(shop, 'guest-2'),
    ];
    for (const post of guests)
      expect((await attach(shop, dish.id, post)).status).toBe(204);
    const unlinked = await addGuestPost(shop, 'unlinked');
    const review = async (postId: string, isDeletedUser = false) => {
      const { userId } = await createReader(api);
      await api.db.dish_reviews.create({
        data: {
          dish_id: photo.dish_id,
          created_dish_media_id: postId,
          user_id: userId,
          rating: 5,
          comment: '感想',
          original_language_code: 'ja',
        },
      });
      if (isDeletedUser)
        await api.db.users.update({
          where: { id: userId },
          data: { deleted_at: new Date() },
        });
    };
    await review(guests[0]);
    await review(guests[1], true);
    await review(unlinked);

    expect(await countsOf(shop, dish.id)).toEqual({
      guestPosts: 2,
      reviews: 1,
      addedPosts: 3,
    });
    await change(shop, dish.id, { dishCategoryId: 'Q2' });
    const rows = await shown(shop.restaurantId);
    const kept = rows.filter(([kind, , origin]) => kind === 'Q1' && origin);
    expect(kept.map(([, , origin, key]) => `${origin} ${key}`)).toEqual(
      expect.arrayContaining(['guest guest', 'guest guest-2']),
    );
    expect(
      rows.filter(([kind, , origin]) => kind === 'Q2' && origin === 'added'),
    ).toHaveLength(3);
    for (const [id, moved] of [
      [photo.id, true],
      [added, true],
      [shared, false],
    ] as const) {
      const { dish_id } = await api.db.dish_media.findUniqueOrThrow({
        where: { id },
      });
      expect([id, dish_id !== photo.dish_id]).toEqual([id, moved]);
    }
    // 種類が未設定の料理では、移すものも残すものも無い
    await change(shop, dish.id, { isPublished: false, dishCategoryId: null });
    expect(await countsOf(shop, dish.id)).toEqual({
      guestPosts: 0,
      reviews: 0,
      addedPosts: 0,
    });
    const refused = await shop.store.staff.call(
      'get',
      postOf(shop, dish.id, 'counts'),
    );
    expect(refused.code).toBe('PERMISSION_DENIED');
  });

  it('種類を別の種類に変更した後に元の種類に戻すと、お客様の投稿とレビューが、再びこの料理に表示される (#2378)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop, { name: '鶏' });
    const guest = await addGuestPost(shop, 'guest');
    expect((await attach(shop, dish.id, guest)).status).toBe(204);
    const { dish_id } = await api.db.dish_media.findUniqueOrThrow({
      where: { id: guest },
    });
    const { userId } = await createReader(api);
    await api.db.dish_reviews.create({
      data: {
        dish_id,
        created_dish_media_id: guest,
        user_id: userId,
        rating: 5,
        comment: '感想',
        original_language_code: 'ja',
      },
    });
    const before = await shown(shop.restaurantId);
    const counts = { guestPosts: 1, reviews: 1, addedPosts: 0 };
    expect(before).toContainEqual(['Q1', '鶏', 'guest', 'guest']);
    expect(await countsOf(shop, dish.id)).toEqual(counts);

    await change(shop, dish.id, { dishCategoryId: 'Q2' });
    expect(await shown(shop.restaurantId)).toContainEqual([
      'Q1',
      null,
      'guest',
      'guest',
    ]);
    expect(await countsOf(shop, dish.id)).toEqual({
      guestPosts: 0,
      reviews: 0,
      addedPosts: 0,
    });

    await change(shop, dish.id, { dishCategoryId: 'Q1' });
    expect(await shown(shop.restaurantId)).toEqual(before);
    expect(await countsOf(shop, dish.id)).toEqual(counts);
  });

  it('種類を空欄にして保存した後に、別の種類か同じ種類を選んでも、写真と投稿が品目と同じ料理に付く (番号 339・340)', async () => {
    for (const next of ['Q2', 'Q1']) {
      const shop = await openShop();
      const dish = await dishWithPhoto(shop, { name: '鶏' });
      await addPost(shop, 'added', { itemId: dish.id });
      await change(shop, dish.id, { isPublished: false, dishCategoryId: null });
      expect([next, await shown(shop.restaurantId)]).toEqual([next, []]);
      await change(shop, dish.id, { isPublished: true, dishCategoryId: next });
      expect(await shown(shop.restaurantId)).toEqual([
        [next, '鶏', 'added', 'added'],
        [next, '鶏', 'store', dish.photo],
      ]);
    }
  });

  it('変更先に利用者の同じ投稿がある場合は、それを使う。取り消しと再度の変更でも、投稿は 1 回だけ出る (番号 109・110・111・194)', async () => {
    const shop = await openShop();
    const dish = await newDish(shop.store, { name: '鍋焼き' });
    await addPost(shop, 'both', { itemId: dish.id });
    await addGuestPost(shop, 'both', 'Q4');
    for (const next of ['Q4', 'Q1', 'Q4']) {
      const { keptPostCount } = await change(shop, dish.id, {
        dishCategoryId: next,
      });
      expect([next, keptPostCount]).toEqual([next, undefined]);
      const rows = await shown(shop.restaurantId);
      expect(rows.filter(([category]) => category === 'Q4')).toEqual([
        ['Q4', next === 'Q4' ? '鍋焼き' : null, 'guest', 'both'],
      ]);
    }
  });

  it('変更先に、登録元の無い非表示の同じ投稿がある場合は、元の料理に残して件数を返す。非表示の投稿は戻らない (番号 112・113)', async () => {
    const shop = await openShop();
    const dish = await newDish(shop.store, { name: '鍋焼き' });
    await addPost(shop, 'both', { itemId: dish.id });
    const hidden = await addGuestPost(shop, 'both', 'Q4');
    await api.db.dish_media.update({
      where: { id: hidden },
      data: { deleted_at: new Date() },
    });
    const { keptPostCount } = await change(shop, dish.id, {
      dishCategoryId: 'Q4',
    });
    expect(keptPostCount).toBe(1);
    const row = await api.db.dish_media.findUniqueOrThrow({
      where: { id: hidden },
    });
    expect(row.deleted_at).not.toBeNull();
    expect(
      (await shown(shop.restaurantId)).filter(
        ([category]) => category === 'Q4',
      ),
    ).toEqual([]);
  });

  it('投稿者が品目を選択した同じ投稿が両方の料理にあっても、投稿は 1 回だけ出て、投稿者の選択は変わらない (番号 319)', async () => {
    const shop = await openShop();
    const [udon, tsukemen] = [
      await newDish(shop.store, { name: 'うどん', dishCategoryId: 'Q4' }),
      await newDish(shop.store, { name: 'つけ麺' }),
    ];
    const [from, to] = [
      await addGuestPost(shop, 'both'),
      await addGuestPost(shop, 'both', 'Q4'),
    ];
    const choose = (menu_item_id: string, dish_media_id: string) =>
      api.db.restaurant_menu_item_media.create({
        data: {
          menu_item_id,
          dish_media_id,
          kind: 'author_post',
          linked_by: randomUUID(),
        },
      });
    await choose(tsukemen.id, from);
    await choose(udon.id, to);
    await change(shop, tsukemen.id, { dishCategoryId: 'Q4' });
    const kinds = await api.db.restaurant_menu_item_media.findMany({
      where: { dish_media_id: to, kind: 'author_post' },
      select: { menu_item_id: true },
    });
    expect(kinds).toEqual([{ menu_item_id: udon.id }]);
    const entries = (await readRestaurantMedia(api, shop.restaurantId)).filter(
      (entry) => entry.dish.category_id === 'Q4',
    );
    expect(idsOf(entries)).toEqual([to]);
  });

  it('2 品目で共有する写真は、片方の種類を変えると、両方の料理に出る。種類を戻すと 1 行に戻る。枚数は常に 1 枚と数える (番号 106・188・189)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop, { name: '醤油' });
    const copied = randomUUID();
    expect((await copy(shop, dish.id, copied)).status).toBe(201);
    await change(shop, copied, { name: '特製', isPublished: true });
    // 同じ写真は、一般向けの一覧に 1 回だけ出る
    const photoCount = () =>
      countPublishedMenuPhotos(api.db, shop.store.storeId);
    expect(await photoCount()).toBe(1);
    expect(
      idsOf(await readRestaurantMedia(api, shop.restaurantId)),
    ).toHaveLength(1);
    await change(shop, copied, { dishCategoryId: 'Q2' });
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q1', '醤油', 'store', dish.photo],
      ['Q2', '特製', 'store', dish.photo],
    ]);
    expect(await photoCount()).toBe(1);
    await change(shop, copied, { dishCategoryId: 'Q1' });
    const rows = await api.db.dish_media.findMany({
      where: { owner_store_id: shop.store.storeId, deleted_at: null },
      select: {
        restaurant_menu_item_media: { select: { menu_item_id: true } },
      },
    });
    expect(rows.map((row) => row.restaurant_menu_item_media.length)).toEqual([
      2,
    ]);
  });

  it.each([
    ['同じ種類', 'Q2', 'Q2'],
    ['別の種類', 'Q2', 'Q4'],
    ['互いの種類', 'Q4', 'Q1'],
  ])(
    '写真と投稿を共有する 2 品目を、1 回の操作で%sに変えても、どちらの品目の写真と投稿も残る (番号 106・269・397)',
    async (_, first, second) => {
      const shop = await openShop();
      const dish = await dishWithPhoto(shop, { name: 'A' });
      await addPost(shop, 'added', { itemId: dish.id });
      await save(await addPost(shop, 'saved', { itemId: dish.id }));
      const copied = randomUUID();
      expect((await copy(shop, dish.id, copied)).status).toBe(201);
      await change(shop, copied, { name: 'B', isPublished: true });
      if (second === 'Q1') await change(shop, copied, { dishCategoryId: 'Q4' });
      const reply = await shop.store.manager.call<ItemsResult>(
        'patch',
        shop.store.path('/menu-items'),
        {
          items: [
            { id: dish.id, set: { dishCategoryId: first } },
            { id: copied, set: { dishCategoryId: second } },
          ],
        },
      );
      expect([reply.status, reply.data.keptPostCount]).toEqual([
        200,
        undefined,
      ]);
      await resizes.run();
      const rowsOf = (category: string, name: string) => [
        [category, name, 'added', 'added'],
        [category, name, 'added', 'saved'],
        [category, name, 'store', dish.photo],
      ];
      // 共有する投稿は、複製して移す。どちらの品目も使わなくなった元の行は、保存した利用者のために «投稿» として残る
      const kept = first === second ? [['Q1', null, 'guest', 'saved']] : [];
      expect(await shown(shop.restaurantId)).toEqual(
        [...kept, ...rowsOf(first, 'A'), ...rowsOf(second, 'B')].sort((a, b) =>
          a.join() < b.join() ? -1 : 1,
        ),
      );
      const posts = await shop.store.manager.call<ItemPosts>(
        'get',
        shop.store.path(`/menu-items/${copied}/posts`),
      );
      expect(posts.data.linked).toHaveLength(2);
      expect(posts.data.candidates.items).toEqual([]);
    },
  );

  it('運営が停止した写真と投稿は、種類の変更・元に戻す操作・複製の後も表示しない (番号 114・115・116・207)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop);
    const post = await addPost(shop, 'stopped', { itemId: dish.id });
    await addPost(shop, 'stopped', { categoryId: 'Q2' });
    const [photo] = await api.db.dish_media.findMany({
      where: { owner_store_id: shop.store.storeId },
    });
    await stop(photo.id);
    await stop(post);
    expect(await shown(shop.restaurantId)).toEqual([]);
    for (const dishCategoryId of ['Q2', 'Q1'])
      await change(shop, dish.id, { dishCategoryId });
    const copied = randomUUID();
    await copy(shop, dish.id, copied);
    await change(shop, copied, { isPublished: true });
    expect(await shown(shop.restaurantId)).toEqual([]);
  });
});

describe('品目の削除と取り消し', () => {
  /** 2 品目と、両方に付いた投稿 */
  async function twoDishes() {
    const shop = await openShop();
    const [first, second] = [
      await newDish(shop.store, { name: '唐揚げ' }),
      await newDish(shop.store, { name: '塩唐揚げ' }),
    ];
    const post = await addPost(shop, 'both', { itemId: first.id });
    expect((await attach(shop, second.id, post)).status).toBe(204);
    return { shop, first: first.id, second: second.id, post };
  }

  it('外す・削除のどちらを先に行っても、投稿は表示されなくなる。削除を取り消すと、その品目だけに戻る (番号 299・331・332・333)', async () => {
    for (const isDetachedFirst of [true, false]) {
      const { shop, first, second, post } = await twoDishes();
      const steps = [
        () => detach(shop, first, post),
        () => change(shop, second, { isDeleted: true }),
      ];
      for (const step of isDetachedFirst ? steps : steps.reverse())
        await step();
      expect(await shown(shop.restaurantId)).toEqual([]);
      expect(await readSuggested(api, shop.restaurantId)).toEqual([]);
      await change(shop, second, { isDeleted: false, isPublished: true });
      expect([isDetachedFirst, await shown(shop.restaurantId)]).toEqual([
        isDetachedFirst,
        [['Q1', '塩唐揚げ', 'added', 'both']],
      ]);
    }
  });

  it('削除すると写真と店舗が追加した投稿が消え、保存か口コミがある投稿は «投稿» として残る。停止した投稿は、取り消しで戻らない (番号 300・301・302・334・335)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop, { name: '唐揚げ' });
    const add = (id: string) => addPost(shop, id, { itemId: dish.id });
    await add('plain');
    const saved = await add('saved');
    await save(saved);
    // 退会した利用者だけが保存した投稿は、残さない
    const left = await add('left');
    await save(left);
    await api.db.$executeRaw`
      UPDATE users SET deleted_at = now()
      WHERE id = (SELECT user_id FROM reactions WHERE target_id = ${left})`;
    const reviewed = await add('reviewed');
    const { dish_id } = await api.db.dish_media.findUniqueOrThrow({
      where: { id: reviewed },
    });
    await api.db.dish_reviews.create({
      data: {
        dish_id,
        user_id: (await createReader(api)).userId,
        rating: 5,
        comment: '感想',
        original_language_code: 'ja',
        created_dish_media_id: reviewed,
      },
    });
    const stopped = await add('stopped');
    const kept = [
      ['Q1', null, 'guest', 'reviewed'],
      ['Q1', null, 'guest', 'saved'],
    ];
    await change(shop, dish.id, { isDeleted: true });
    expect(await shown(shop.restaurantId)).toEqual(kept);
    // 掲載していない投稿も、運営が停止の対象として記録できる
    await api.db.$executeRaw`
      INSERT INTO restaurant_media_stops (restaurant_id, provider, external_content_id)
      SELECT ${shop.restaurantId}::uuid, provider, external_content_id
      FROM dish_media_external_embeddings WHERE dish_media_id = ${stopped}::uuid`;
    await change(shop, dish.id, { isDeleted: false, isPublished: true });
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q1', '唐揚げ', 'added', 'left'],
      ['Q1', '唐揚げ', 'added', 'plain'],
      ['Q1', '唐揚げ', 'guest', 'reviewed'],
      ['Q1', '唐揚げ', 'guest', 'saved'],
      ['Q1', '唐揚げ', 'store', dish.photo],
    ]);
    // 品目を削除せずに外した場合も、結果は同じになる
    for (const id of [left, reviewed, saved]) await detach(shop, dish.id, id);
    expect(await shown(shop.restaurantId)).toEqual([
      ...kept,
      ['Q1', '唐揚げ', 'added', 'plain'],
      ['Q1', '唐揚げ', 'store', dish.photo],
    ]);
  });

  it('削除した品目に付いていた投稿は、別の品目の種類の変更で移した先に付けて表示する (番号 336)', async () => {
    const shop = await openShop();
    const [deleted, moved] = [
      await newDish(shop.store, { name: '唐揚げ' }),
      await newDish(shop.store, { name: '南蛮', dishCategoryId: 'Q2' }),
    ];
    await addPost(shop, 'both', { itemId: deleted.id });
    await addPost(shop, 'both', { itemId: moved.id, categoryId: 'Q2' });
    await change(shop, deleted.id, { isDeleted: true });
    await change(shop, moved.id, { dishCategoryId: 'Q1' });
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q1', '南蛮', 'added', 'both'],
    ]);
  });

  it('削除した品目の種類は変えられない。取り消すと、同じ料理に写真と投稿が戻る (番号 365)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop, { name: '鶏' });
    await addPost(shop, 'added', { itemId: dish.id });
    await change(shop, dish.id, { isDeleted: true });
    const refused = await changeDish(shop.store, dish.id, {
      dishCategoryId: 'Q2',
    });
    expect([refused.status, refused.code]).toEqual([404, 'NOT_FOUND']);
    await change(shop, dish.id, { isDeleted: false, isPublished: true });
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q1', '鶏', 'added', 'added'],
      ['Q1', '鶏', 'store', dish.photo],
    ]);
  });

  it('削除した品目には、削除の取り消しを含まない変更を受け付けない。削除の送信し直しは、削除の日時を変えない (番号 365・378)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop, { name: '鶏' });
    await addPost(shop, 'added', { itemId: dish.id });
    const read = () =>
      api.db.restaurant_menu_items.findUniqueOrThrow({
        where: { id: dish.id },
        include: { dishes: true },
      });
    const deletionCount = () =>
      api.db.audit_logs.count({
        where: { store_id: shop.store.storeId, action: 'menu_item.deleted' },
      });
    await change(shop, dish.id, { isDeleted: true });
    const deleted = await read();
    for (const set of [
      { dishCategoryId: 'Q2' },
      { isDeleted: true, dishCategoryId: 'Q2' },
      { isDeleted: true, name: '別の料理' },
      { isDeleted: true, isPublished: true },
    ]) {
      const refused = await changeDish(shop.store, dish.id, set);
      expect([set, refused.status, refused.code]).toEqual([
        set,
        404,
        'NOT_FOUND',
      ]);
    }
    await change(shop, dish.id, { isDeleted: true });
    expect(await read()).toEqual(deleted);
    expect(await deletionCount()).toBe(1);
    // 取り消しと種類の変更は、1 回で送れる。写真と投稿は、同じ料理に付く
    await change(shop, dish.id, {
      isDeleted: false,
      isPublished: true,
      dishCategoryId: 'Q2',
    });
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q2', '鶏', 'added', 'added'],
      ['Q2', '鶏', 'store', dish.photo],
    ]);
  });
});

describe('店舗が追加した投稿と、品目の複製', () => {
  it('品目に付いていない投稿も、一覧と提案に出る。ページを非公開にすると出ず、保存した利用者には残る (番号 190・213・214)', async () => {
    const shop = await openShop();
    const post = await addPost(shop, 'alone');
    const page = { ...shop.store, restaurantId: shop.restaurantId };
    const listed = async () => [
      (await shown(shop.restaurantId)).length,
      (await readSuggested(api, shop.restaurantId)).length,
    ];
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q1', null, 'added', 'alone'],
    ]);
    expect(await listed()).toEqual([1, 1]);
    await setPageVisibility(api, page, false);
    expect(await listed()).toEqual([0, 0]);
    const { data } = await visitorOf(api)<{ items: unknown[] }>(
      'get',
      `/v1/dish-media?ids=${post}`,
    );
    expect(data.items).toHaveLength(1);
    await setPageVisibility(api, page, true);
    expect(await listed()).toEqual([1, 1]);
  });

  it('店舗が追加した投稿を区別して返す。最後の料理から外すと、関連付け直せない。お客様の投稿は関連付け直せる (#2378)', async () => {
    const shop = await openShop();
    const dish = await newDish(shop.store, { name: '鶏' });
    const other = await newDish(shop.store, { name: 'ほかの鶏' });
    const added = await addPost(shop, 'added', { itemId: dish.id });
    const guest = await addGuestPost(shop, 'guest');
    expect((await attach(shop, dish.id, guest)).status).toBe(204);
    const marks = async (itemId: string) => {
      const { data } = await shop.store.manager.call<ItemPosts>(
        'get',
        shop.store.path(`/menu-items/${itemId}/posts`),
      );
      const [linked, candidates] = [data.linked, data.candidates.items].map(
        (posts) =>
          new Map(posts.map((post) => [post.id, post.isAddedByStore] as const)),
      );
      return { linked, candidates };
    };
    const both = new Map([
      [added, true],
      [guest, false],
    ]);
    expect(await marks(dish.id)).toEqual({
      linked: both,
      candidates: new Map(),
    });
    expect(await marks(other.id)).toEqual({
      linked: new Map(),
      candidates: both,
    });
    // ほかの料理に関連付いている間は、外しても関連付け直せる
    expect((await attach(shop, other.id, added)).status).toBe(204);
    await detach(shop, dish.id, added);
    expect((await attach(shop, dish.id, added)).status).toBe(204);
    await detach(shop, other.id, added);
    await detach(shop, dish.id, added);
    await detach(shop, dish.id, guest);
    const refused = await attach(shop, dish.id, added);
    expect([refused.status, refused.code]).toEqual([404, 'NOT_FOUND']);
    expect((await attach(shop, dish.id, guest)).status).toBe(204);
    expect(await marks(dish.id)).toEqual({
      linked: new Map([[guest, false]]),
      candidates: new Map(),
    });
  });

  it('複製は写真と、店舗が付けた投稿を引き継ぐ。投稿者が選択した投稿は引き継がない (番号 330)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop, { name: '唐揚げ' });
    await addPost(shop, 'added', { itemId: dish.id });
    const chosen = await addGuestPost(shop, 'chosen');
    await api.db.restaurant_menu_item_media.create({
      data: {
        menu_item_id: dish.id,
        dish_media_id: chosen,
        kind: 'author_post',
        linked_by: randomUUID(),
      },
    });
    const id = randomUUID();
    expect((await copy(shop, dish.id, id)).status).toBe(201);
    await change(shop, id, { name: '夜', isPublished: true });
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q1', '唐揚げ', 'added', 'added'],
      ['Q1', '唐揚げ', 'guest', 'chosen'],
      ['Q1', '唐揚げ', 'store', dish.photo],
      ['Q1', '夜', 'added', 'added'],
      ['Q1', '夜', 'store', dish.photo],
    ]);
  });

  it('下書きの投稿は複製に引き継ぎ、品目の削除の取り消しと種類の選択のときに登録する。停止した投稿は残る (番号 423・425)', async () => {
    const shop = await openShop();
    const [deleted, blank, stopped] = [
      await newDish(shop.store, { name: '削除' }),
      await newDish(shop.store, {
        name: '空欄',
        dishCategoryId: null,
        isPublished: false,
      }),
      await newDish(shop.store, { name: '停止' }),
    ];
    await change(shop, deleted.id, { isDeleted: true });
    await api.db.restaurant_media_stops.create({
      data: {
        restaurant_id: shop.restaurantId,
        provider: PROVIDER,
        external_content_id: 'stopped',
      },
    });
    const draft = (id: string, item: string) => ({ ...SAME, id, item });
    const readDraft = async (): Promise<{ id: string; item: string }[]> => {
      const [row] = await api.db.$queryRaw<{ posts: [] | null }[]>`
        SELECT draft_links -> 'posts' AS posts FROM business.stores
        WHERE id = ${shop.store.storeId}::uuid`;
      return row.posts ?? [];
    };
    const posts = [
      draft('deleted', deleted.id),
      draft('blank', blank.id),
      draft('stopped', stopped.id),
    ];
    await api.db.$executeRaw`
      UPDATE business.stores SET draft_links = ${JSON.stringify({ posts })}::jsonb
      WHERE id = ${shop.store.storeId}::uuid`;

    const copied = randomUUID();
    await copy(shop, blank.id, copied);
    expect((await readDraft()).map(({ id, item }) => [id, item])).toEqual([
      ['deleted', deleted.id],
      ['blank', blank.id],
      ['stopped', stopped.id],
      ['blank', copied],
    ]);
    await change(shop, deleted.id, { isDeleted: false, isPublished: true });
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q1', '削除', 'added', 'deleted'],
    ]);
    await change(shop, blank.id, { isPublished: true, dishCategoryId: 'Q2' });
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q1', '削除', 'added', 'deleted'],
      ['Q2', '空欄', 'added', 'blank'],
    ]);
    expect((await readDraft()).map(({ id, item }) => [id, item])).toEqual([
      ['stopped', stopped.id],
      ['blank', copied],
    ]);
  });
});

describe('昼と夜の価格と売り切れ', () => {
  /** 店舗詳細の 1 枚の価格 [夜か共通の価格, 昼の価格] と、写真に付く価格 */
  async function prices(shop: Shop) {
    const [card] = (await readDishes(api, shop.restaurantId)).cards;
    const { data } = await visitorOf(api)<DishCardMedia>(
      'get',
      `/v1/restaurants/${shop.restaurantId}/dishes/${card.id}/media`,
    );
    expect(data.items.map((one) => one.price)).toEqual([card.price]);
    expect(data.dish?.price).toEqual(card.price);
    return [card.price?.amount, card.price?.lunch?.amount ?? null];
  }

  it('昼と夜の価格を両方示し、提供する時間帯が 1 つなら、その時間帯の価格だけを示す (番号 134・170・223〜226)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop, {
      priceAmount: 1200,
      lunchPriceAmount: 900,
    });
    expect(await prices(shop)).toEqual([1200, 900]);
    await change(shop, dish.id, { servingSlots: ['lunch'] });
    expect(await prices(shop)).toEqual([900, null]);
    await change(shop, dish.id, { servingSlots: ['dinner'] });
    expect(await prices(shop)).toEqual([1200, null]);
    // 昼から外して戻しても、昼の価格は残る
    await change(shop, dish.id, { servingSlots: [] });
    expect(await prices(shop)).toEqual([1200, 900]);
    // 店舗が夜のメニューの全体を止めている間は、昼の価格だけを示す
    expect((await pauseSlot(shop, 'dinner')).status).toBe(204);
    expect(await prices(shop)).toEqual([900, null]);
  });

  /** 昼または夜のメニュー全体の停止と再開 */
  const pauseSlot = (
    { store }: Shop,
    slot: string,
    isPaused = true,
    member = store.manager,
  ) =>
    member.call('put', store.path('/page/slots/visibility'), {
      slot,
      isPaused,
    });
  /** 停止中の時間帯。店舗ページの設定と料理の一覧に、同じ値を返す */
  const pausedSlots = async ({ store }: Shop) => {
    const page = await store.manager.call<StorePage>(
      'get',
      store.path('/page'),
    );
    const { pausedSlots: slots } = await readCatalog(store);
    expect(slots).toEqual(page.data.pausedSlots);
    return slots;
  };

  it('昼だけ・夜だけ・両方のメニューの停止が、店舗詳細・店舗の投稿の一覧・店舗提案に反映される。お客様の投稿は残り、再開すると元に戻る', async () => {
    const shop = await openShop();
    /** 写真・投稿の ID と、試験での名前 */
    const names = new Map<string, string>();
    for (const [name, dishCategoryId, servingSlots] of [
      ['終日', 'Q1', []],
      ['昼だけ', 'Q2', ['lunch']],
      ['夜だけ', 'Q3', ['dinner']],
    ] as const) {
      const dish = { name, dishCategoryId, servingSlots };
      const { id } = await dishWithPhoto(shop, dish);
      const [photo] = await api.db.restaurant_menu_item_media.findMany({
        where: { menu_item_id: id },
      });
      names.set(photo.dish_media_id, `${name}の写真`);
    }
    const dinner = { name: '夜の投稿', dishCategoryId: 'Q4' };
    const { id: itemId } = await newDish(shop.store, {
      ...dinner,
      servingSlots: ['dinner'],
    });
    const target = { itemId, categoryId: 'Q4' };
    names.set(await addPost(shop, 'slot-dinner', target), '夜の投稿');
    names.set(await addGuestPost(shop, 'slot-guest', 'Q5'), 'お客様の投稿');
    // 写真の無い料理は、価格の一覧に出る
    await newDish(shop.store, { name: '昼の定食', servingSlots: ['lunch'] });

    const named = (entries: Parameters<typeof idsOf>[0]) =>
      idsOf(entries)
        .map((id) => names.get(id))
        .toSorted();
    /** 店舗詳細の料理名と、写真・投稿。写真・投稿は、3 つの経路で同じものが出ることを確かめる */
    const read = async () => {
      const dishes = await readDishes(api, shop.restaurantId);
      const detail: DishCardMedia['items'][number]['entry'][] = [];
      const suggested: typeof detail = [];
      for (const card of dishes.cards) {
        const { data } = await visitorOf(api)<DishCardMedia>(
          'get',
          `/v1/restaurants/${shop.restaurantId}/dishes/${card.id}/media`,
        );
        detail.push(...data.items.map(({ entry }) => entry));
      }
      for (const category of ['Q1', 'Q2', 'Q3', 'Q4', 'Q5'])
        suggested.push(
          ...(await readSuggested(api, shop.restaurantId, category)),
        );
      const media = named(suggested);
      expect(named(detail)).toEqual(media);
      expect(named(await readRestaurantMedia(api, shop.restaurantId))).toEqual(
        media,
      );
      return {
        media,
        dishes: dishNames(dishes).toSorted(),
      };
    };
    const all = await read();
    const [guest, allDay] = ['お客様の投稿', '終日の写真'];
    expect(all).toEqual({
      media: [guest, '夜だけの写真', '夜の投稿', '昼だけの写真', allDay],
      dishes: ['そば', '夜だけ', '夜の投稿', '昼だけ', '昼の定食', '終日'],
    });

    expect((await pauseSlot(shop, 'lunch')).status).toBe(204);
    expect(await pausedSlots(shop)).toEqual(['lunch']);
    expect(await read()).toEqual({
      media: [guest, '夜だけの写真', '夜の投稿', allDay],
      dishes: ['そば', '夜だけ', '夜の投稿', '終日'],
    });
    expect((await pauseSlot(shop, 'dinner')).status).toBe(204);
    expect(await pausedSlots(shop)).toEqual(['lunch', 'dinner']);
    expect(await read()).toEqual({ media: [guest], dishes: ['そば'] });
    expect((await pauseSlot(shop, 'lunch', false)).status).toBe(204);
    expect(await read()).toEqual({
      media: [guest, '昼だけの写真', allDay],
      dishes: ['そば', '昼だけ', '昼の定食', '終日'],
    });
    expect((await pauseSlot(shop, 'dinner', false)).status).toBe(204);
    expect(await pausedSlots(shop)).toEqual([]);
    expect(await read()).toEqual(all);
  });

  it('昼と夜のメニューの停止は、同時に変えても両方が残り、同じ操作を繰り返しても変わらない。公開の権限が無い担当者と、ほかの店舗は変えられない', async () => {
    const shop = await openShop();
    const replies = await inOrder(
      api,
      (tx) => lockActiveStore(tx, shop.store.storeId),
      [
        () => pauseSlot(shop, 'lunch'),
        () => pauseSlot(shop, 'dinner'),
        () => pauseSlot(shop, 'lunch'),
      ],
    );
    expect(replies.map(({ status }) => status)).toEqual([204, 204, 204]);
    expect((await pausedSlots(shop)).toSorted()).toEqual(['dinner', 'lunch']);
    const other = await openShop();
    expect([
      (await pauseSlot(shop, 'lunch', false, shop.store.staff)).status,
      (await pauseSlot(shop, 'lunch', false, other.store.owner)).status,
      (await pauseSlot(shop, 'night')).status,
    ]).toEqual([403, 404, 400]);
    expect(await pausedSlots(shop)).toHaveLength(2);
    expect(await pausedSlots(other)).toEqual([]);

    const unverified = await openShopOf(api, false);
    const refused = await pauseSlot(unverified, 'lunch');
    expect([refused.status, refused.code]).toEqual([409, 'STORE_NOT_VERIFIED']);
    const history = await api.db.audit_logs.findMany({
      where: { store_id: shop.store.storeId, action: { contains: '_menu_' } },
      orderBy: { created_at: 'asc' },
      select: { action: true },
    });
    expect(history.map(({ action }) => action)).toEqual([
      'store.lunch_menu_paused',
      'store.dinner_menu_paused',
      'store.lunch_menu_paused',
    ]);
  });

  it('昼と夜の価格を一括で変更する。昼の価格だけを残す変更は拒否する (番号 146・153・222)', async () => {
    const shop = await openShop();
    const items = [
      await newDish(shop.store, { priceAmount: 800, lunchPriceAmount: 650 }),
      await newDish(shop.store, { priceAmount: 500 }),
    ];
    const { data, status } = await shop.store.manager.call<ItemsResult>(
      'patch',
      shop.store.path('/menu-items'),
      {
        items: [
          { id: items[0].id, set: { priceAmount: 880, lunchPriceAmount: 720 } },
          { id: items[1].id, set: { priceAmount: 550 } },
        ],
      },
    );
    expect(status).toBe(200);
    expect(
      data.items.map((item) => [item.priceAmount, item.lunchPriceAmount]),
    ).toEqual([
      [880, 720],
      [550, null],
    ]);
    const refused = await changeDish(shop.store, items[0].id, {
      priceAmount: null,
    });
    expect([refused.status, refused.body.message]).toEqual([
      400,
      'lunch_price_alone',
    ]);
  });

  it('昼だけの売り切れでは、写真を提案に使い続ける。昼と夜が売り切れると使わず、1 回の解除で両方が戻る (番号 157・171・262)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop);
    const stock = async (state: string, slot?: string) => {
      const { status } = await shop.store.manager.call(
        'post',
        shop.store.path('/menu-items/stock'),
        { itemIds: [dish.id], state, ...(slot && { slot }) },
      );
      expect(status).toBe(200);
      const { cards } = await readDishes(api, shop.restaurantId);
      const suggested = await readSuggested(api, shop.restaurantId);
      return [cards[0].isSoldOut, cards[0].soldOutSlots, idsOf(suggested)];
    };
    const [{ id: photo }] = await api.db.dish_media.findMany({
      where: { owner_store_id: shop.store.storeId },
    });
    expect(await stock('today', 'lunch')).toEqual([false, ['lunch'], [photo]]);
    expect(await stock('today', 'dinner')).toEqual([
      true,
      ['lunch', 'dinner'],
      [],
    ]);
    expect(await stock('available', 'dinner')).toEqual([
      false,
      ['lunch'],
      [photo],
    ]);
    await stock('today');
    expect(await stock('available')).toEqual([false, [], [photo]]);
    // 店舗の写真だけを除く。投稿は、売り切れの間も提案に使う
    const post = await addPost(shop, 'added', { itemId: dish.id });
    expect(await stock('today')).toEqual([true, ['lunch', 'dinner'], [post]]);
  });
});

describe('ほかの店舗への複製と、表の出力', () => {
  it('ほかの店舗へ複製した品目は、複製先の店舗の料理に付く。昼の価格とサイズ、コースの説明文を引き継ぎ、非公開で入る (番号 147)', async () => {
    const shop = await openShop();
    const { store } = shop;
    const sizes = [
      { kind: 'size', name: '並', priceDelta: 0, servingSlot: null },
      { kind: 'addition', name: 'ご飯', priceDelta: 100, servingSlot: 'lunch' },
    ];
    await dishWithPhoto(shop, {
      name: '唐揚げ',
      priceAmount: 800,
      lunchPriceAmount: 650,
      options: sizes,
    });
    await newDish(store, {
      name: '未設定',
      dishCategoryId: null,
      isPublished: false,
    });
    const course = await store.manager.call('post', store.path('/courses'), {
      id: randomUUID(),
      name: '鳥づくしコース',
      description: '唐揚げ、サラダ',
      priceAmount: 4000,
      servicePeriodIds: [store.servicePeriodId],
      seatTypeIds: [store.seatTypeId],
    });
    expect(course.status).toBe(201);
    // コースの写真は、料理を指定せずに保存する
    await api.db.courses.updateMany({
      where: { store_id: store.storeId },
      data: { image_paths: ['test/course.jpg'] },
    });
    const toStoreId = randomUUID();
    const restaurantId = await createTestRestaurant(api, '複製先の店舗');
    await api.db.stores.create({
      data: {
        id: toStoreId,
        organization_id: store.organizationId,
        restaurant_id: restaurantId,
        display_name: '2 号店',
        timezone: 'Asia/Tokyo',
        store_settings: { create: { web_enabled: false } },
        store_sync: { create: {} },
      },
    });
    const seatType = await api.db.seat_types.create({
      data: { store_id: toStoreId, name: 'テーブル' },
    });
    const dinner = {
      store_id: toStoreId,
      name: 'ディナー',
      days_of_week: [5, 6],
      start_minute: 18 * 60,
      end_minute: 22 * 60,
      last_entry_minute: 20 * 60,
    };
    await api.db.service_periods.create({
      data: { ...dinner, is_active: false },
    });
    const period = await api.db.service_periods.create({ data: dinner });
    await passSecondFactor(api, store.owner);
    const input = {
      fromStoreId: store.storeId,
      toStoreId,
      parts: ['courses', 'menus'],
    };
    const path = `/v1/business/organizations/${store.organizationId}/store-copies`;
    const { data } = await store.owner.call<{ revision: string }>(
      'post',
      `${path}/preview`,
      input,
    );
    const { revision } = data;
    const copied = await store.owner.call('post', path, { ...input, revision });
    expect(copied.status).toBe(204);
    const rows = await api.db.restaurant_menu_items.findMany({
      where: { owner_store_id: toStoreId },
      orderBy: { name: 'asc' },
      include: {
        dishes: true,
        restaurant_menu_item_media: true,
        restaurant_menu_item_options: { orderBy: { sort_order: 'asc' } },
      },
    });
    expect(rows).toMatchObject([
      {
        name: '唐揚げ',
        price_amount: 800n,
        lunch_price_amount: 650n,
        is_published: false,
        dishes: { restaurant_id: restaurantId, category_id: 'Q1' },
        restaurant_menu_item_media: [],
        restaurant_menu_item_options: [
          { name: '並', serving_slot: null },
          { name: 'ご飯', serving_slot: 'lunch' },
        ],
      },
      { name: '未設定', dish_id: null },
    ]);
    // 時間帯と席の種類は、複製先の同じ名前のものに付け替える。写真は、複製先の店舗が登録する
    expect(
      await api.db.courses.findMany({ where: { store_id: toStoreId } }),
    ).toMatchObject([
      {
        name: '鳥づくしコース',
        description: '唐揚げ、サラダ',
        price_amount: 4000n,
        image_paths: [],
        is_active: false,
        service_period_ids: [period.id],
        seat_type_ids: [seatType.id],
      },
    ]);
  });

  it('店舗と会社の表の出力に、昼と夜の価格を分けて書く', async () => {
    const { store } = await openShop();
    await newDish(store, { priceAmount: 800, lunchPriceAmount: 650 });
    await passSecondFactor(api, store.owner);
    const { data: file } = await store.owner.call<{ csv: string }>(
      'post',
      store.path('/exports/menus'),
      { reason: '確認' },
    );
    const { data: all } = await store.owner.call<{
      files: { name: string; csv: string }[];
    }>('post', `/v1/business/organizations/${store.organizationId}/exports`, {
      reason: '確認',
    });
    const menus = all.files.find(({ name }) => name === 'menus');
    for (const csv of [file.csv, menus?.csv ?? '']) {
      const [head, row] = csv
        .replace(/^\ufeff/, '')
        .split('\r\n')
        .map((line) => line.split(','));
      const at = (name: string) => row[head.indexOf(name)];
      expect([at('価格'), at('ランチの価格')]).toEqual(['800', '650']);
    }
  });
});

describe('同時の操作', () => {
  /** 店舗の鍵の前に、操作を渡した順に並べる */
  const queued = <T>(shop: Shop, operations: readonly (() => Promise<T>)[]) =>
    inOrder(api, (tx) => lockStoreMedia(tx, shop.store.storeId), operations);
  const statusOf = (replies: readonly Reply[]) =>
    replies.map((reply) => reply.status);

  it('同じ店舗マスターの 2 つの店舗アカウントが、同じ種類の品目を同時に登録しても、料理の行は 1 件になる (番号 69)', async () => {
    const shop = await openShop();
    // 運営者の交代を申請中の、認証前の店舗アカウント
    const pending = await openShopOf(api, false);
    await api.db.stores.update({
      where: { id: pending.store.storeId },
      data: { restaurant_id: shop.restaurantId },
    });
    const added = await Promise.all(
      [shop, pending, shop, pending].map(({ store }) =>
        newDish(store, { dishCategoryId: 'Q4', isPublished: false }),
      ),
    );
    const rows = await api.db.restaurant_menu_items.findMany({
      where: { id: { in: added.map((item) => item.id) } },
      select: { dish_id: true },
    });
    const dishes = await api.db.dishes.findMany({
      where: { restaurant_id: shop.restaurantId, category_id: 'Q4' },
    });
    expect(dishes).toHaveLength(1);
    expect(rows).toEqual(added.map(() => ({ dish_id: dishes[0].id })));
  });

  it('昼と夜の売り切れを同時に登録しても、両方が残る (番号 131・264)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop);
    const soldOut = (slot: string) => () =>
      shop.store.manager.call<ItemsResult>(
        'post',
        shop.store.path('/menu-items/stock'),
        { itemIds: [dish.id], state: 'today', slot },
      );
    const holdRow = (tx: Tx) =>
      tx.$queryRaw`SELECT 1 FROM restaurant_menu_items WHERE id = ${dish.id}::uuid FOR UPDATE`;
    const replies = await inOrder(api, holdRow, [
      soldOut('lunch'),
      soldOut('dinner'),
    ]);
    expect(statusOf(replies)).toEqual([200, 200]);
    const [card] = (await readDishes(api, shop.restaurantId)).cards;
    expect(card).toMatchObject({
      isSoldOut: true,
      soldOutSlots: ['lunch', 'dinner'],
    });
  });

  it('種類の変更と写真の追加を同時に行うと、追加した写真は変更の後の料理に付く (番号 266)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop, { name: '麺' });
    const [current] = await api.db.dish_media.findMany({
      where: { owner_store_id: shop.store.storeId },
    });
    const next = (await uploaded(api, shop.store)) as { uploadPath: string };
    const replies = await queued(shop, [
      () => changeDish(shop.store, dish.id, { dishCategoryId: 'Q4' }),
      () =>
        changeDish(shop.store, dish.id, { media: [{ id: current.id }, next] }),
    ]);
    expect(statusOf(replies)).toEqual([200, 200]);
    await resizes.run();
    expect(await shown(shop.restaurantId)).toEqual(
      [
        ['Q4', '麺', 'store', dish.photo],
        ['Q4', '麺', 'store', next.uploadPath],
      ].sort((a, b) => (a.join() < b.join() ? -1 : 1)),
    );
  });

  it('写真を共有する 2 品目の種類を同時に変えると、写真は 1 行のまま両方の品目に付く (番号 269)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop, { name: '醤油' });
    const copied = randomUUID();
    await copy(shop, dish.id, copied);
    await change(shop, copied, { name: '特製', isPublished: true });
    const replies = await queued(
      shop,
      [dish.id, copied].map(
        (id) => () => changeDish(shop.store, id, { dishCategoryId: 'Q4' }),
      ),
    );
    expect(statusOf(replies)).toEqual([200, 200]);
    await resizes.run();
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q4', '特製', 'store', dish.photo],
      ['Q4', '醤油', 'store', dish.photo],
    ]);
    expect(
      await api.db.dish_media.count({
        where: { owner_store_id: shop.store.storeId, deleted_at: null },
      }),
    ).toBe(1);
  });

  it('種類の変更で複製された投稿と写真も、同時に行った運営の停止で止まる (番号 275)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop, { name: '麺' });
    const shared = await newDish(shop.store, { name: '別の麺' });
    const post = await addPost(shop, 'stopped', { itemId: dish.id });
    await attach(shop, shared.id, post);
    const move = () =>
      changeDish(shop.store, dish.id, { dishCategoryId: 'Q4' }).then(
        (reply) => reply.status,
      );
    const [status, stopped] = await inOrder<unknown>(
      api,
      (tx) => lockPosts(tx, shop.restaurantId, ['stopped']),
      [move, () => stop(post)],
    );
    expect([status, stopped]).toEqual([200, { storeId: shop.store.storeId }]);
    await resizes.run();
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q4', '麺', 'store', dish.photo],
    ]);

    const [photo] = await api.db.dish_media.findMany({
      where: { owner_store_id: shop.store.storeId, deleted_at: null },
    });
    await queued<unknown>(shop, [
      () => changeDish(shop.store, dish.id, { dishCategoryId: 'Q1' }),
      () => stop(photo.id),
    ]);
    expect(await shown(shop.restaurantId)).toEqual([]);
  });

  it('投稿を外す操作の後に付ける操作が続くと、付けられない。表示されない投稿との対応は残らない (番号 353)', async () => {
    const shop = await openShop();
    const [first, second] = [
      await newDish(shop.store, { name: '唐揚げ' }),
      await newDish(shop.store, { name: '塩唐揚げ' }),
    ];
    const post = await addPost(shop, 'moving', { itemId: first.id });
    const replies = await queued(shop, [
      () => shop.store.manager.call('delete', postOf(shop, first.id, post)),
      () => attach(shop, second.id, post),
    ]);
    expect(statusOf(replies)).toEqual([204, 404]);
    expect(await linksOf(post)).toBe(0);
    expect(await shown(shop.restaurantId)).toEqual([]);
  });

  it('店舗が投稿を外すのと同時に利用者が保存すると、先に保存した投稿は «投稿» として残り、先に外した投稿は保存できない (番号 468)', async () => {
    const shop = await openShop();
    const dish = await newDish(shop.store);
    const posts = [
      await addPost(shop, 'saved-first', { itemId: dish.id }),
      await addPost(shop, 'detached-first', { itemId: dish.id }),
    ];
    const { call } = await createReader(api);
    const savePost = (post: string) => () =>
      call('post', `/v1/dish-media/${post}/reaction`, { action_type: 'save' });
    const detachPost = (post: string) => () =>
      shop.store.manager.call('delete', postOf(shop, dish.id, post));
    const both = (post: string, operations: (() => Promise<Reply>)[]) =>
      inOrder(
        api,
        (tx) =>
          tx.$queryRaw`SELECT id FROM dish_media WHERE id = ${post}::uuid FOR UPDATE`,
        operations,
      );
    const [saved, detached] = await both(posts[0], [
      savePost(posts[0]),
      detachPost(posts[0]),
    ]);
    expect(statusOf([saved, detached])).toEqual([201, 204]);
    const [first, second] = await both(posts[1], [
      detachPost(posts[1]),
      savePost(posts[1]),
    ]);
    expect(statusOf([first, second])).toEqual([204, 404]);
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q1', null, 'guest', 'saved-first'],
    ]);
    expect(
      await api.db.reactions.findMany({
        where: { target_id: { in: posts }, action_type: 'save' },
        select: { target_id: true },
      }),
    ).toEqual([{ target_id: posts[0] }]);
  });

  it('同じ投稿を 2 つの品目に同時に付けると、両方に付く (番号 108・265)', async () => {
    const shop = await openShop();
    const items = [
      await newDish(shop.store, { name: '唐揚げ' }),
      await newDish(shop.store, { name: '塩唐揚げ' }),
    ];
    const post = await addPost(shop, 'shared');
    const replies = await queued(
      shop,
      items.map(
        ({ id }) =>
          () =>
            attach(shop, id, post),
      ),
    );
    expect(statusOf(replies)).toEqual([204, 204]);
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q1', '唐揚げ', 'added', 'shared'],
      ['Q1', '塩唐揚げ', 'added', 'shared'],
    ]);
  });

  it('品目の削除と同時に、その品目に投稿を付ける操作・種類を変える操作は拒否する (番号 354・378)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop, { name: '唐揚げ' });
    const guest = await addGuestPost(shop, 'guest');
    const replies = await queued<Reply>(shop, [
      () => changeDish(shop.store, dish.id, { isDeleted: true }),
      () => attach(shop, dish.id, guest),
      () => changeDish(shop.store, dish.id, { dishCategoryId: 'Q2' }),
    ]);
    expect(statusOf(replies)).toEqual([200, 404, 404]);
    expect(await linksOf(guest)).toBe(0);
    await change(shop, dish.id, { isDeleted: false, isPublished: true });
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q1', null, 'guest', 'guest'],
      ['Q1', '唐揚げ', 'store', dish.photo],
    ]);
  });

  it('品目の複製と写真の取り外しを同時に行うと、写真は複製した品目に残る (番号 355)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop, { name: '唐揚げ' });
    const id = randomUUID();
    const replies = await queued<Reply>(shop, [
      () => copy(shop, dish.id, id),
      () => changeDish(shop.store, dish.id, { media: [] }),
    ]);
    expect(statusOf(replies)).toEqual([201, 200]);
    await change(shop, id, { name: '夜', isPublished: true });
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q1', '夜', 'store', dish.photo],
    ]);
  });

  it('解約の処理を待った操作は拒否する。品目と投稿の対応は変わらない (番号 373・374)', async () => {
    const shop = await openShop();
    const dish = await newDish(shop.store, { name: '唐揚げ' });
    const post = await addPost(shop, 'kept', { itemId: dish.id });
    const replies = await inOrder<Reply>(
      api,
      async (tx) => {
        await lockStoreMedia(tx, shop.store.storeId);
        await tx.stores.update({
          where: { id: shop.store.storeId },
          data: { status: 'closed', closed_at: new Date() },
        });
      },
      [
        () => changeDish(shop.store, dish.id, { isDeleted: true }),
        () => shop.store.manager.call('delete', postOf(shop, dish.id, post)),
        () => copy(shop, dish.id, randomUUID()),
      ],
    );
    expect(replies.map((reply) => [reply.status, reply.code])).toEqual(
      replies.map(() => [409, 'STORE_CLOSED']),
    );
    expect(await linksOf(post)).toBe(1);
  });

  it('料理の種類の整理を待った変更は、整理の後の料理から写真と投稿を移す (番号 375)', async () => {
    const shop = await openShop();
    const dish = await dishWithPhoto(shop, { name: '鶏' });
    await addPost(shop, 'added', { itemId: dish.id });
    const [reply] = await inOrder(
      api,
      async (tx) => {
        // 整理の処理と同じ鍵と順序。料理の行を、整理の後の種類の行に付け替える
        await lockStoreMedia(tx, shop.store.storeId);
        const { id } = await tx.dishes.create({
          data: { restaurant_id: shop.restaurantId, category_id: 'Q4' },
        });
        await tx.dish_media.updateMany({
          where: {
            restaurant_menu_item_media: { some: { menu_item_id: dish.id } },
          },
          data: { dish_id: id },
        });
        await tx.restaurant_menu_items.update({
          where: { id: dish.id },
          data: { dish_id: id },
        });
      },
      [() => changeDish(shop.store, dish.id, { dishCategoryId: 'Q2' })],
    );
    expect(reply.status).toBe(200);
    await resizes.run();
    expect(await shown(shop.restaurantId)).toEqual([
      ['Q2', '鶏', 'added', 'added'],
      ['Q2', '鶏', 'store', dish.photo],
    ]);
  });
});
