import type { DishCardMedia, PostMenuItem } from '@shared/contracts/dishes';
import type { ItemPosts } from '@shared/contracts/menus';
import type { CreateDishMediaResponse, DishMediaEntry } from '@shared/v1/res';
import { startTestApi, type Caller, type TestApi } from './support/api';
import {
  changeDish,
  createPost,
  createReader,
  createTestCategories,
  holdResizes,
  idsOf,
  newDish,
  newDishes,
  openShop as openShopOf,
  readDishes,
  readRestaurantMedia,
  readSuggested,
  type Shop,
  uploaded,
  visitorOf,
} from './support/menu';
import { createTestRestaurant } from './support/store';

/**
 * #2246 一般向けの «この店の料理» と、投稿と料理の関連付け。
 * 並び順・表示名・価格などの規則は shared/domain/__tests__/dishCards.test.ts で固定し、ここは DB と API の経路を確かめる。
 */
let api: TestApi;
let resizes: ReturnType<typeof holdResizes>;
beforeAll(async () => {
  api = await startTestApi();
  resizes = holdResizes(api);
  await createTestCategories(api);
});
// 投稿の画像は実体が無いため、ほかの試験で登録した投稿の縮小を実行しない
beforeEach(() => {
  resizes.queued.length = 0;
});
afterAll(() => api.close());

const openShop = () => openShopOf(api);
async function photos(shop: Shop, count = 1) {
  const media: object[] = [];
  for (let index = 0; index < count; index += 1)
    media.push(await uploaded(api, shop.store));
  return media;
}
const readMedia = (
  restaurantId: string,
  cardId: string,
  query = '',
  call = visitorOf(api),
) =>
  call<DishCardMedia>(
    'get',
    `/v1/restaurants/${restaurantId}/dishes/${cardId}/media${query}`,
  );
/** 投稿者による料理の選択 */
const select = (call: Caller, postId: string, menuItemId: string | null) =>
  call<PostMenuItem>('put', `/v1/dish-media/${postId}/menu-item`, {
    menuItemId,
  });
const postsPath = ({ store }: Shop, itemId: string, postId = '') =>
  store.path(`/menu-items/${itemId}/posts${postId && `/${postId}`}`);
const readPosts = async (shop: Shop, itemId: string, query = '') =>
  (
    await shop.store.manager.call<ItemPosts>(
      'get',
      `${postsPath(shop, itemId)}${query}`,
    )
  ).data;

describe('この店の料理', () => {
  it('登録した料理と、関連付いていない投稿を 1 つの一覧にし、選択した種類・いいねの多い順に並べる', async () => {
    const shop = await openShop();
    const { store, restaurantId } = shop;
    const author = await createReader(api);
    const [fried, spicy, skewers, beer] = await newDishes(store, [
      { name: '鶏の唐揚げ', media: await photos(shop, 2) },
      { name: '唐揚げ（甘辛）', media: await photos(shop) },
      {
        name: '焼き鳥盛り合わせ',
        dishCategoryId: 'Q2',
        priceAmount: null,
        priceNote: '時価',
        media: await photos(shop),
      },
      {
        name: '生ビール',
        dishCategoryId: 'Q3',
        priceAmount: 500,
        options: [{ kind: 'size', name: '小', priceDelta: -150 }],
        media: await photos(shop),
      },
      { name: '塩唐揚げ' },
    ]);
    await resizes.run();
    const popular = await createPost(api, restaurantId, {
      userId: author.userId,
      likes: 8,
    });
    await createPost(api, restaurantId, { userId: author.userId, likes: 3 });
    const { dish_id: dishId } = await api.db.dish_media.findUniqueOrThrow({
      where: { id: popular },
    });
    await api.db.dish_reviews.createMany({
      data: [4, 5].map((rating) => ({
        dish_id: dishId,
        user_id: author.userId,
        rating,
        comment: '感想',
        original_language_code: 'ja',
      })),
    });

    const { cards, priceList, filters } = await readDishes(api, restaurantId);
    expect(
      cards.map((card) => [card.type, card.name, card.mediaCount]),
    ).toEqual([
      ['registered', '鶏の唐揚げ', 2],
      ['registered', '唐揚げ（甘辛）', 1],
      ['posts', '唐揚げ', 2],
      ['registered', '焼き鳥盛り合わせ', 1],
      ['registered', '生ビール', 1],
    ]);
    expect(filters).toEqual(['drink']);
    // 写真の無い料理は、価格の一覧にだけ表示する
    expect(priceList.flatMap((group) => group.dishes)).toMatchObject([
      { name: '塩唐揚げ', price: { amount: 680 } },
    ]);
    // 登録した料理は価格、投稿だけの 1 枚は評価を表示する
    expect(cards.map((card) => card.rating)).toEqual([
      null,
      null,
      { average: 4.5, count: 2 },
      null,
      null,
    ]);
    expect(cards.map((card) => card.price)).toEqual([
      expect.objectContaining({ amount: 680, isFrom: false }),
      expect.objectContaining({ amount: 680 }),
      null,
      expect.objectContaining({ amount: null, note: '時価' }),
      expect.objectContaining({ amount: 350, isFrom: true }),
    ]);
    expect(cards.map((card) => card.cover)).toMatchObject([
      { dishMediaId: fried.media[0].id, origin: 'store' },
      { dishMediaId: spicy.media[0].id, origin: 'store' },
      { dishMediaId: popular, origin: 'guest' },
      { dishMediaId: skewers.media[0].id, origin: 'store' },
      { dishMediaId: beer.media[0].id, origin: 'store' },
    ]);
    expect(cards.every((card) => card.cover.thumbnailUrl)).toBe(true);

    const chosen = await readDishes(api, restaurantId, '?dishCategoryId=Q2');
    expect(chosen.cards[0].name).toBe('焼き鳥盛り合わせ');
    // 売り切れの料理は最後に並べ、«売り切れ» を表示する
    await store.staff.call('post', store.path('/menu-items/stock'), {
      itemIds: [fried.id],
      state: 'today',
    });
    const last = (await readDishes(api, restaurantId)).cards.at(-1);
    expect(last).toMatchObject({ name: '鶏の唐揚げ', isSoldOut: true });
  });

  it('1 枚の素材を、店舗の写真・お客様の投稿の順に、続きから読み込める。お客様の投稿には価格を付けない', async () => {
    const shop = await openShop();
    const { restaurantId } = shop;
    const author = await createReader(api);
    const dish = await newDish(shop.store, {
      description: '自家製のたれ',
      media: await photos(shop, 2),
      translations: { en: { name: 'Fried chicken' } },
    });
    await resizes.run();
    const [low, high] = [
      await createPost(api, restaurantId, { userId: author.userId, likes: 1 }),
      await createPost(api, restaurantId, { userId: author.userId, likes: 5 }),
    ];
    for (const id of [low, high])
      expect((await select(author.call, id, dish.id)).status).toBe(200);

    const { cards } = await readDishes(api, restaurantId);
    expect(cards).toMatchObject([{ name: '鶏の唐揚げ', mediaCount: 4 }]);
    const order = [...dish.media.map((media) => media.id), high, low];
    const read: DishCardMedia['items'][number][] = [];
    let cursor: string | null = '';
    for (let page = 0; page < 3 && cursor !== null; page += 1) {
      const { status, data } = await readMedia(
        restaurantId,
        cards[0].id,
        `?limit=3${cursor && `&cursor=${cursor}`}`,
      );
      expect(status).toBe(200);
      expect(data.card).toEqual(cards[0]);
      expect(data.dish).toMatchObject({ description: '自家製のたれ' });
      read.push(...data.items);
      cursor = data.nextCursor;
    }
    expect(read.map((one) => one.entry.dish_media.id)).toEqual(order);
    expect(read.map((one) => one.origin)).toEqual([
      'store',
      'store',
      'guest',
      'guest',
    ]);
    expect(read.map((one) => [one.name, one.price?.amount ?? null])).toEqual([
      ['鶏の唐揚げ', 680],
      ['鶏の唐揚げ', 680],
      ['鶏の唐揚げ', null],
      ['鶏の唐揚げ', null],
    ]);
    const english = await readMedia(restaurantId, cards[0].id, '?lang=en-US');
    expect(english.data.items[0].name).toBe('Fried chicken');
    expect((await readMedia(restaurantId, 'item-unknown')).status).toBe(404);
  });

  it('PR の投稿には «PR» を表示し、削除した投稿と処理中の投稿は含めない', async () => {
    const { restaurantId } = await openShop();
    const { userId } = await createReader(api);
    const [sponsored, processing, deleted] = [
      await createPost(api, restaurantId, { userId, likes: 1 }),
      await createPost(api, restaurantId, { userId, likes: 5 }),
      await createPost(api, restaurantId, { userId, likes: 9 }),
    ];
    await api.db.disclosures.create({
      data: { dish_media_id: sponsored, reason: 'self_declared' },
    });
    await api.db.dish_media.update({
      where: { id: processing },
      data: { media_processing_status: 'processing' },
    });
    await api.db.dish_media.update({
      where: { id: deleted },
      data: { deleted_at: new Date() },
    });
    const { cards } = await readDishes(api, restaurantId);
    expect(cards).toMatchObject([
      {
        name: '唐揚げ',
        mediaCount: 1,
        cover: { dishMediaId: sponsored, isSponsored: true },
      },
    ]);
  });

  it('店舗向けの登録が無い店舗でも、投稿の一覧を返す', async () => {
    const restaurantId = await createTestRestaurant(api, '登録の無い店舗');
    const { userId } = await createReader(api);
    const post = await createPost(api, restaurantId, { userId });
    const { cards, priceList } = await readDishes(api, restaurantId);
    expect(priceList).toEqual([]);
    expect(cards).toMatchObject([
      { type: 'posts', name: '唐揚げ', cover: { dishMediaId: post } },
    ]);
    const { data } = await readMedia(restaurantId, cards[0].id);
    expect(data.dish).toBeNull();
    expect(data.items).toMatchObject([{ origin: 'guest', price: null }]);
  });
});

describe('投稿と料理の関連付け', () => {
  it('投稿者は、同じ種類の掲載中の料理を選択し、取り消せる。ほかの利用者は変更できない', async () => {
    const shop = await openShop();
    const { store, restaurantId } = shop;
    const author = await createReader(api);
    const [dish, other, draft] = await newDishes(store, [
      { name: '鶏の唐揚げ' },
      { name: '焼き鳥', dishCategoryId: 'Q2' },
      { name: '試作の唐揚げ', isPublished: false },
    ]);
    const elsewhere = await newDish((await openShop()).store);
    const post = await createPost(api, restaurantId, {
      userId: author.userId,
    });
    const chosen = await select(author.call, post, dish.id);
    expect([chosen.status, chosen.data]).toEqual([
      200,
      { menuItem: { id: dish.id, name: '鶏の唐揚げ' } },
    ]);
    for (const [itemId, status, code] of [
      [other.id, 422, 'CATEGORY_MISMATCH'],
      [draft.id, 404, 'NOT_FOUND'],
      [elsewhere.id, 404, 'NOT_FOUND'],
    ] as const) {
      const refused = await select(author.call, post, itemId);
      expect([refused.status, refused.code]).toEqual([status, code]);
    }
    const stranger = await createReader(api);
    expect((await select(stranger.call, post, null)).status).toBe(403);
    expect((await readDishes(api, restaurantId)).cards).toMatchObject([
      { type: 'registered', name: '鶏の唐揚げ', cover: { dishMediaId: post } },
    ]);

    const cancelled = await select(author.call, post, null);
    expect(cancelled.data).toEqual({ menuItem: null });
    expect((await readDishes(api, restaurantId)).cards).toMatchObject([
      { type: 'posts', name: '唐揚げ' },
    ]);
  });

  it('投稿する時に料理を選択できる。選択できない料理を指定しても、投稿は完了する', async () => {
    const shop = await openShop();
    const author = await createReader(api);
    const [dish, other] = await newDishes(shop.store, [
      { name: '鶏の唐揚げ' },
      { name: '焼き鳥', dishCategoryId: 'Q2' },
    ]);
    const category = { restaurant_id: shop.restaurantId, category_id: 'Q1' };
    const { id: dishId } = await api.db.dishes.upsert({
      where: { restaurant_id_category_id: category },
      create: category,
      update: {},
    });
    const post = async (menuItemId?: string) => {
      const path = `test/user-uploads/${author.userId}/post.webp`;
      const { status, data } = await author.call<CreateDishMediaResponse>(
        'post',
        '/v1/dish-media',
        {
          dishId,
          mediaPath: path,
          thumbnailPath: path,
          mediaType: 'image',
          menuItemId,
        },
      );
      expect(status).toBe(201);
      return data;
    };
    expect((await post(dish.id)).menuItem).toEqual({
      id: dish.id,
      name: '鶏の唐揚げ',
    });
    expect((await post(other.id)).menuItem).toBeNull();
    // 指定しない場合の応答は、公開済みのアプリが受け取る形のまま
    expect(await post()).not.toHaveProperty('menuItem');
  });

  it('店舗は、種類が同じ投稿だけを候補から関連付け、取り消せる。操作者と日時を記録する', async () => {
    const shop = await openShop();
    const { store, restaurantId } = shop;
    const { userId } = await createReader(api);
    const [dish, second] = await newDishes(store, [
      { name: '鶏の唐揚げ' },
      { name: '唐揚げ（甘辛）' },
    ]);
    const post = await createPost(api, restaurantId, { userId });
    const other = await createPost(api, restaurantId, {
      userId,
      categoryId: 'Q2',
    });
    const before = await readPosts(shop, dish.id);
    expect(before.linked).toEqual([]);
    expect(before.candidates.items.map((one) => one.id)).toEqual([post]);

    const link = (itemId: string, postId: string) =>
      store.manager.call('put', postsPath(shop, itemId, postId));
    expect((await link(dish.id, post)).status).toBe(204);
    // 再送しても、結果は変わらない
    expect((await link(dish.id, post)).status).toBe(204);
    expect((await link(second.id, post)).status).toBe(204);
    const mismatched = await link(dish.id, other);
    expect([mismatched.status, mismatched.code]).toEqual([
      422,
      'CATEGORY_MISMATCH',
    ]);
    const { linked, candidates } = await readPosts(shop, dish.id);
    expect(linked).toMatchObject([{ id: post, linkedBy: 'store' }]);
    expect(linked[0].linkedMs).toBeGreaterThan(Date.now() - 60_000);
    expect(candidates.items).toEqual([]);
    expect(
      (await readDishes(api, restaurantId)).cards.map((card) => card.name),
    ).toEqual(['鶏の唐揚げ', '唐揚げ（甘辛）', '焼き鳥']);

    const removed = await store.manager.call(
      'delete',
      postsPath(shop, dish.id, post),
    );
    expect(removed.status).toBe(204);
    expect((await readPosts(shop, dish.id)).linked).toEqual([]);
    const history = await api.db.audit_logs.findMany({
      where: { store_id: store.storeId, action: { contains: '.post_' } },
      orderBy: { created_at: 'asc' },
      select: { action: true, target_id: true, actor_id: true },
    });
    const actor_id = store.manager.memberId;
    expect(history).toEqual([
      { action: 'menu_item.post_linked', target_id: dish.id, actor_id },
      { action: 'menu_item.post_linked', target_id: second.id, actor_id },
      { action: 'menu_item.post_unlinked', target_id: dish.id, actor_id },
    ]);
    const refused = await store.staff.call('get', postsPath(shop, dish.id));
    expect(refused.code).toBe('PERMISSION_DENIED');
  });

  it('投稿者の選択を優先し、店舗は変更できない。店舗の関連付けは、投稿者の選択で置き換わる', async () => {
    const shop = await openShop();
    const { store, restaurantId } = shop;
    const author = await createReader(api);
    const [first, second] = await newDishes(store, [
      { name: '鶏の唐揚げ' },
      { name: '唐揚げ（甘辛）' },
    ]);
    const post = await createPost(api, restaurantId, {
      userId: author.userId,
    });
    const path = (itemId: string) => postsPath(shop, itemId, post);
    await store.manager.call('put', path(first.id));
    await select(author.call, post, second.id);
    expect((await readPosts(shop, first.id)).linked).toEqual([]);
    expect((await readPosts(shop, second.id)).linked).toMatchObject([
      { id: post, linkedBy: 'author' },
    ]);
    // 投稿者がほかの料理を選択した投稿は、候補にも表示しない
    expect((await readPosts(shop, first.id)).candidates.items).toEqual([]);
    const refused = await store.manager.call('put', path(first.id));
    expect([refused.status, refused.code]).toEqual([409, 'LINKED_BY_AUTHOR']);
    await store.manager.call('delete', path(second.id));
    expect((await readPosts(shop, second.id)).linked).toHaveLength(1);
  });

  it('料理の種類を変更すると、種類の異なる投稿は、その料理に表示しない', async () => {
    const shop = await openShop();
    const author = await createReader(api);
    const dish = await newDish(shop.store);
    const post = await createPost(api, shop.restaurantId, {
      userId: author.userId,
    });
    await select(author.call, post, dish.id);
    await changeDish(shop.store, dish.id, { dishCategoryId: 'Q2' });
    const names = async () =>
      (await readDishes(api, shop.restaurantId)).cards.map((card) => card.name);
    expect(await names()).toEqual(['唐揚げ']);
    await changeDish(shop.store, dish.id, { dishCategoryId: 'Q1' });
    expect(await names()).toEqual(['鶏の唐揚げ']);
  });
});

describe('公開済みのアプリが使用する応答', () => {
  it('店舗詳細・投稿の応答は、料理の登録と関連付けの後も同じ内容を返す', async () => {
    const shop = await openShop();
    const { restaurantId } = shop;
    const author = await createReader(api);
    const post = await createPost(api, restaurantId, {
      userId: author.userId,
      likes: 2,
    });
    const other = await createPost(api, restaurantId, {
      userId: author.userId,
      categoryId: 'Q2',
    });
    const byId = async () =>
      (
        await visitorOf(api)<{ items: DishMediaEntry[] }>(
          'get',
          `/v1/dish-media?ids=${post}`,
        )
      ).data.items;
    /** 署名付きの URL は、読み取るたびに変わる */
    const stable = (entries: readonly DishMediaEntry[]) =>
      entries.map((entry) => ({
        ...entry,
        dish_media: {
          ...entry.dish_media,
          mediaUrl: null,
          thumbnailImageUrl: null,
        },
      }));
    const read = async () => [
      stable(await readRestaurantMedia(api, restaurantId)),
      stable(await byId()),
    ];
    const before = await read();
    expect(idsOf(before[0]).toSorted()).toEqual([post, other].toSorted());

    const dish = await newDish(shop.store);
    await select(author.call, post, dish.id);
    expect(await read()).toEqual(before);
    for (const entries of before)
      for (const entry of entries)
        expect(entry.dish_media).not.toHaveProperty('menuItem');
  });

  it('店舗提案には、関連付いた料理名を加える。売り切れの料理の写真は表示しない', async () => {
    const shop = await openShop();
    const { store, restaurantId } = shop;
    const author = await createReader(api);
    const dish = await newDish(store, {
      name: '若鶏の唐揚げ',
      media: await photos(shop),
    });
    await resizes.run();
    const [photo] = await readSuggested(api, restaurantId);
    expect(photo.dish_media).toMatchObject({
      isStorePhoto: true,
      menuItem: { id: dish.id, name: '若鶏の唐揚げ' },
    });
    // お客様の投稿がある場合は、店舗の写真を使用しない
    const post = await createPost(api, restaurantId, {
      userId: author.userId,
      impressions: 200,
    });
    const [unlinked] = await readSuggested(api, restaurantId);
    expect(unlinked.dish_media).toMatchObject({ id: post, menuItem: null });
    await select(author.call, post, dish.id);
    const [linked] = await readSuggested(api, restaurantId);
    expect(linked.dish_media.menuItem).toEqual({
      id: dish.id,
      name: '若鶏の唐揚げ',
    });

    await api.db.dish_media.update({
      where: { id: post },
      data: { deleted_at: new Date() },
    });
    await store.staff.call('post', store.path('/menu-items/stock'), {
      itemIds: [dish.id],
      state: 'today',
    });
    expect(await readSuggested(api, restaurantId)).toEqual([]);
  });

  it('同じ写真を 2 品目に登録している場合、本日売り切れにした品目ではなく、注文できる品目の名前を付ける', async () => {
    const shop = await openShop();
    const media = await photos(shop);
    const first = await newDish(shop.store, { name: '先の鶏', media });
    const second = await newDish(shop.store, { name: '後の鶏', media });
    await resizes.run();
    const nameOf = async () =>
      (await readSuggested(api, shop.restaurantId)).map(
        ({ dish_media }) => dish_media.menuItem?.name,
      );
    const stock = async (itemId: string, state: string, slot?: string) => {
      const { status } = await shop.store.staff.call(
        'post',
        shop.store.path('/menu-items/stock'),
        { itemIds: [itemId], state, ...(slot && { slot }) },
      );
      expect(status).toBe(200);
    };
    expect(await nameOf()).toEqual(['先の鶏']);
    // 昼だけの売り切れでは、夜に注文できるため変えない
    await stock(first.id, 'today', 'lunch');
    expect(await nameOf()).toEqual(['先の鶏']);
    await stock(first.id, 'today');
    expect(await nameOf()).toEqual(['後の鶏']);
    await stock(first.id, 'available');
    await stock(second.id, 'today');
    expect(await nameOf()).toEqual(['先の鶏']);
  });
});
