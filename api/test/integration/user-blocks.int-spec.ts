import { randomUUID } from 'node:crypto';
import { ModuleRef } from '@nestjs/core';
import type { DishCardMedia, RestaurantDishes } from '@shared/contracts/dishes';
import type {
  DishMediaEntry,
  NotificationItem,
  QueryMyDishesResponse,
} from '@shared/v1/res';
import { CloudTasksService } from '../../src/core/cloud-tasks/cloud-tasks.service';
import { RemoteConfigService } from '../../src/core/remote-config/remote-config.service';
import type { NotificationJobPayload } from '../../src/internal/notifications/notification-job.interface';
import { NotificationJobService } from '../../src/internal/notifications/notification-job.service';
import { NotificationsRepository } from '../../src/v1/notifications/notifications.repository';
import { NotificationsService } from '../../src/v1/notifications/notifications.service';
import * as comments from '../../src/v1/review-comments/shown-comments';
import * as userBlocks from '../../src/v1/user-blocks/user-blocks';
import { type Caller, startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  createPost,
  createTestCategories,
  idsOf,
  newDish,
  openShop,
  type Shop,
  uploaded,
  visitorOf,
} from './support/menu';
import { createTestRestaurant } from './support/store';

/**
 * #2402 利用者のブロックを、投稿・レビュー・通知の表示に反映する。
 * どちらがブロックした場合も、双方に表示しない。取り消すと、元の表示に戻る。
 */
let api: TestApi;
let isPublic: jest.SpyInstance;
let push: jest.SpyInstance;
beforeAll(async () => {
  api = await startTestApi();
  await createTestCategories(api);
  // 1 ページに収まらない件数を作るための、料理の種類
  await api.db.$executeRaw`
    INSERT INTO dish_categories (id, label_en, labels, image_url, tags)
    SELECT 'QP' || n, 'Page ' || n, '{}', '', '{}' FROM generate_series(1, 60) n`;
});
afterAll(() => api?.close());
beforeEach(() => {
  isPublic = jest
    .spyOn(api.get(RemoteConfigService), 'areReviewCommentsPublic')
    .mockResolvedValue(true);
  push = jest
    .spyOn(NotificationsService.prototype, 'sendPushNotification')
    .mockResolvedValue();
  jest
    .spyOn(CloudTasksService.prototype, 'enqueueNotification')
    .mockImplementation(async (payload) => {
      const jobs = await api
        .get(ModuleRef)
        .resolve(NotificationJobService, undefined, { strict: false });
      await jobs.processNotificationJob(payload);
    });
});
afterEach(() => jest.restoreAllMocks());

type Person = { userId: string; call: Caller };
async function createPerson(): Promise<Person> {
  const user = createTestUser();
  await api.db.users.create({
    data: {
      id: user.userId,
      display_name: `利用者 ${user.userId.slice(0, 8)}`,
      username: `u${user.userId.slice(0, 8)}`,
      preferred_locale: 'ja-JP',
    },
  });
  return {
    userId: user.userId,
    call: api.caller({ authorization: `Bearer ${user.token}` }),
  };
}
const react = (
  by: { userId: string },
  target_type: string,
  target_id: string,
  action_type: string,
  created_at = new Date(),
) =>
  api.db.reactions.create({
    data: {
      user_id: by.userId,
      target_type,
      target_id,
      action_type,
      created_at,
      created_version: 'test',
      lock_no: 0,
    },
  });
const block = (by: Person, target: { userId: string }) =>
  react(by, 'users', target.userId, 'block');
const unblock = async (by: Person, target: Person) =>
  expect(
    (await by.call('delete', `/v1/users/me/blocked-users/${target.userId}`))
      .data,
  ).toEqual({ isUnblocked: true });

const dishOf = async (mediaId: string) =>
  (await api.db.dish_media.findUniqueOrThrow({ where: { id: mediaId } }))
    .dish_id;
async function createReview(
  dishId: string,
  {
    by,
    on = null,
    rating = 5,
    at = new Date(),
  }: {
    by: { userId: string | null };
    on?: string | null;
    rating?: number;
    at?: Date;
  },
): Promise<string> {
  const review = await api.db.dish_reviews.create({
    data: {
      dish_id: dishId,
      comment: '感想',
      original_language_code: 'ja',
      user_id: by.userId,
      imported_user_name: by.userId ? null : '取り込み',
      rating,
      created_dish_media_id: on,
      created_at: at,
    },
  });
  return review.id;
}

/** ブロックする前・A から・B から・取り消した後の順に確かめる。B の内容が A に見えるかを `isShown` が返す */
async function expectHiddenWhileBlocked(
  [a, b]: readonly [Person, Person],
  isShown: () => Promise<boolean>,
): Promise<void> {
  expect(await isShown()).toBe(true);
  for (const [by, target] of [
    [a, b],
    [b, a],
  ] as const) {
    await block(by, target);
    expect(await isShown()).toBe(false);
    await unblock(by, target);
    expect(await isShown()).toBe(true);
  }
}

const searchAt = async (
  { call }: Pick<Person, 'call'>,
  restaurantId: string,
): Promise<DishMediaEntry[]> => {
  const { latitude, longitude } = await api.db.restaurants.findUniqueOrThrow({
    where: { id: restaurantId },
  });
  const { status, data } = await call<DishMediaEntry[]>(
    'get',
    `/v1/dish-media/search?location=${latitude},${longitude}&radius=500&categoryId=Q1&limit=5`,
  );
  expect(status).toBe(200);
  return data;
};
const byIds = async ({ call }: Pick<Person, 'call'>, ids: readonly string[]) =>
  (
    await call<{ items: DishMediaEntry[]; notFound: string[] }>(
      'get',
      `/v1/dish-media?${ids.map((id) => `ids=${id}`).join('&')}`,
    )
  ).data;
type Page = { data: DishMediaEntry[]; nextCursor: string | null };
const pageOf = async ({ call }: Pick<Person, 'call'>, path: string) => {
  const { status, body } = await call('get', path);
  expect(status).toBe(200);
  return body.data as Page;
};
/** 最後のページまで読む。1 ページの件数も返す */
async function readAll(person: Pick<Person, 'call'>, path: string) {
  const ids: string[] = [];
  const sizes: number[] = [];
  let cursor: string | null = null;
  do {
    const mark: string = path.includes('?') ? '&' : '?';
    const page: Page = await pageOf(
      person,
      cursor ? `${path}${mark}cursor=${encodeURIComponent(cursor)}` : path,
    );
    ids.push(...idsOf(page.data));
    sizes.push(page.data.length);
    cursor = page.nextCursor;
  } while (cursor && sizes.length < 20);
  return { ids, sizes };
}

describe('店舗の提案と、投稿の一覧', () => {
  it('写真がブロックした人の投稿だけの店舗は、投稿の無い店舗と同じに扱う。双方に表示せず、取り消すと戻る', async () => {
    const { restaurantId } = await openShop(api);
    const [me, author, other] = [
      await createPerson(),
      await createPerson(),
      await createPerson(),
    ];
    const post = await createPost(api, restaurantId, { userId: author.userId });
    await expectHiddenWhileBlocked([me, author], async () => {
      expect(idsOf(await searchAt(other, restaurantId))).toEqual([post]);
      return idsOf(await searchAt(me, restaurantId)).includes(post);
    });
  });

  it('ブロックした人の投稿を除いた中から、店舗の代表を選ぶ。自分の投稿・投稿者の無い投稿は除かない', async () => {
    const { restaurantId } = await openShop(api);
    const [me, blocked] = [await createPerson(), await createPerson()];
    await block(me, blocked);
    await createPost(api, restaurantId, {
      userId: blocked.userId,
      impressions: 10,
      likes: 10,
    });
    const imported = await createPost(api, restaurantId, { userId: null });
    for (let i = 0; i < 3; i++)
      expect(idsOf(await searchAt(me, restaurantId))).toEqual([imported]);
    const list = `/v1/restaurants/${restaurantId}/dish-media`;
    expect(idsOf((await pageOf(me, list)).data)).toEqual([imported]);

    const mine = await createPost(api, restaurantId, {
      userId: me.userId,
      likes: 1,
    });
    await block(blocked, me);
    expect(idsOf((await pageOf(me, list)).data)).toEqual([mine]);
    expect(idsOf((await pageOf(blocked, list)).data)).not.toContain(mine);
  });

  it('店舗が登録した写真は、登録した担当者をブロックしても表示する', async () => {
    const shop = await openShop(api);
    const me = await createPerson();
    const item = await newDish(shop.store, {
      media: [await uploaded(api, shop.store)],
    });
    await api.db.dish_media.updateMany({
      where: { owner_store_id: shop.store.storeId },
      data: {
        media_processing_status: 'completed',
        thumbnail_processing_status: 'completed',
      },
    });
    await block(me, { userId: shop.store.manager.userId });
    const [entry] = await searchAt(me, shop.restaurantId);
    expect(entry.dish_media.isStorePhoto).toBe(true);
    const { data } = await me.call<RestaurantDishes>(
      'get',
      `/v1/restaurants/${shop.restaurantId}/dishes`,
    );
    expect(data.cards.map((card) => card.menuItemId)).toEqual([item.id]);
  });

  it('ID の指定では、削除された投稿と同じ応答にする', async () => {
    const { restaurantId } = await openShop(api);
    const [me, author] = [await createPerson(), await createPerson()];
    const [hidden, deleted, imported] = [
      await createPost(api, restaurantId, { userId: author.userId }),
      await createPost(api, restaurantId, { userId: null }),
      await createPost(api, restaurantId, { userId: null }),
    ];
    await api.db.dish_media.update({
      where: { id: deleted },
      data: { deleted_at: new Date() },
    });
    await expectHiddenWhileBlocked([me, author], async () => {
      const { items, notFound } = await byIds(me, [hidden, deleted, imported]);
      const isShown = idsOf(items).includes(hidden);
      expect(idsOf(items)).toEqual(isShown ? [hidden, imported] : [imported]);
      expect(notFound).toEqual(isShown ? [deleted] : [hidden, deleted]);
      return isShown;
    });
    await block(me, author);
    expect((await byIds(me, [hidden])).items).toEqual([]);
    expect(idsOf((await byIds(author, [hidden])).items)).toEqual([hidden]);
  });

  it('店舗の投稿の一覧は、1 ページの件数を減らさず、続きの位置も重複・欠落しない', async () => {
    const { restaurantId } = await openShop(api);
    const [me, blocked] = [await createPerson(), await createPerson()];
    const shown: string[] = [];
    for (let n = 1; n <= 9; n++) {
      const id = await createPost(api, restaurantId, {
        userId: n % 2 ? null : blocked.userId,
        categoryId: `QP${n}`,
        likes: 20 - n,
      });
      if (n % 2) shown.push(id);
    }
    await block(blocked, me);
    expect(
      await readAll(me, `/v1/restaurants/${restaurantId}/dish-media?limit=2`),
    ).toEqual({ ids: shown, sizes: [2, 2, 1] });
  });

  it('店舗の代替のサムネイルに、ブロックした人の投稿を使わない', async () => {
    const restaurantId = await createTestRestaurant(api, '代替のサムネイル');
    const [me, author] = [await createPerson(), await createPerson()];
    const post = await createPost(api, restaurantId, { userId: author.userId });
    await api.db.dish_media.update({
      where: { id: post },
      data: { thumbnail_path: 'test/of-author.webp' },
    });
    await expectHiddenWhileBlocked([me, author], async () => {
      const { data } = await me.call('get', `/v1/restaurants/${restaurantId}`);
      return JSON.stringify(data.restaurant.imageUrls ?? null).includes(
        'of-author',
      );
    });
  });
});

describe('店舗詳細の料理', () => {
  const dishes = async ({ call }: Person, restaurantId: string) =>
    (
      await call<RestaurantDishes>(
        'get',
        `/v1/restaurants/${restaurantId}/dishes`,
      )
    ).data;

  it('ブロックした人の投稿を、表紙・枚数・素材から除く。評価は全員に同じ値を返す', async () => {
    const { restaurantId } = await openShop(api);
    const [me, author] = [await createPerson(), await createPerson()];
    const popular = await createPost(api, restaurantId, {
      userId: author.userId,
      likes: 9,
    });
    const rest: string[] = [];
    for (const likes of [3, 2, 1])
      rest.push(await createPost(api, restaurantId, { userId: null, likes }));
    await createReview(await dishOf(popular), { by: author, rating: 2 });
    await createReview(await dishOf(popular), { by: me, rating: 5 });

    await expectHiddenWhileBlocked([me, author], async () => {
      const { cards } = await dishes(me, restaurantId);
      const isShown = cards[0].cover.dishMediaId === popular;
      expect(cards).toHaveLength(1);
      expect(cards[0].mediaCount).toBe(isShown ? 4 : 3);
      expect(cards[0].rating).toEqual({ average: 3.5, count: 2 });
      const read = async (query: string) =>
        (
          await me.call<DishCardMedia>(
            'get',
            `/v1/restaurants/${restaurantId}/dishes/${encodeURIComponent(cards[0].id)}/media${query}`,
          )
        ).data;
      const first = await read('?limit=2');
      const second = await read(`?limit=2&cursor=${first.nextCursor}`);
      expect(
        [...first.items, ...second.items].map((one) => one.entry.dish_media.id),
      ).toEqual(isShown ? [popular, ...rest] : rest);
      expect(first.items).toHaveLength(2);
      return isShown;
    });
  });

  it('店舗が自分の料理に関連付けたお客様の投稿は、お客様のものとして除く。店舗の料理は残す', async () => {
    const shop = await openShop(api);
    const [me, author] = [await createPerson(), await createPerson()];
    const item = await newDish(shop.store);
    const post = await createPost(api, shop.restaurantId, {
      userId: author.userId,
    });
    await api.db.restaurant_menu_item_media.create({
      data: {
        menu_item_id: item.id,
        dish_media_id: post,
        kind: 'store_post',
        linked_by: shop.store.manager.userId,
      },
    });
    await expectHiddenWhileBlocked([me, author], async () => {
      const { cards, priceList } = await dishes(me, shop.restaurantId);
      const isShown = cards.some((card) => card.cover.dishMediaId === post);
      // 写真が無くなった料理は、価格の一覧に移る
      expect([
        cards.map((card) => card.menuItemId),
        priceList.flatMap((group) => group.dishes.map(({ id }) => id)),
      ]).toEqual(isShown ? [[item.id], []] : [[], [item.id]]);
      return isShown;
    });
  });

  it('写真がブロックした人の投稿だけの料理は、一覧に表示しない', async () => {
    const { restaurantId } = await openShop(api);
    const [me, author] = [await createPerson(), await createPerson()];
    await createPost(api, restaurantId, { userId: author.userId });
    await block(author, me);
    expect((await dishes(me, restaurantId)).cards).toEqual([]);
    expect((await dishes(author, restaurantId)).cards).toHaveLength(1);
  });
});

describe('レビュー', () => {
  it('投稿に付くレビューから除き、空いた分はほかのレビューで補う。件数・平均・いいねの件数は変えない', async () => {
    const { restaurantId } = await openShop(api);
    const [me, blocked, other] = [
      await createPerson(),
      await createPerson(),
      await createPerson(),
    ];
    const post = await createPost(api, restaurantId, {
      userId: null,
      likes: 7,
    });
    const dishId = await dishOf(post);
    const old = (n: number) => new Date(Date.UTC(2026, 0, n));
    const hidden = [
      await createReview(dishId, { by: blocked, rating: 1, at: old(1) }),
      await createReview(dishId, { by: blocked, rating: 1, at: old(2) }),
    ];
    const shown: string[] = [];
    for (const [n, by] of [
      me,
      { userId: null },
      other,
      other,
      other,
      other,
    ].entries())
      shown.push(await createReview(dishId, { by, at: old(3 + n) }));

    const entryFor = async (person: Person, language?: string) => {
      const query = `/v1/dish-media?ids=${post}`;
      const { data } = await person.call<{ items: DishMediaEntry[] }>(
        'get',
        query,
      );
      expect(language).toBeUndefined();
      return data.items[0];
    };
    const before = await entryFor(me);
    expect(before.dish_reviews.map(({ id }) => id)).toEqual([
      ...hidden,
      ...shown.slice(0, 4),
    ]);
    await block(me, blocked);
    const after = await entryFor(me);
    expect(after.dish_reviews.map(({ id }) => id)).toEqual(shown);
    expect(after.dish).toEqual(before.dish);
    expect(after.dish_media.likeCount).toBe(7);
    expect(
      (await entryFor(blocked)).dish_reviews.map(({ id }) => id),
    ).not.toContain(shown[0]);
  });

  it('端末の言語のレビューを先に表示する場合も、ブロックした人のものを除く', async () => {
    const { restaurantId } = await openShop(api);
    const [me, blocked] = [await createPerson(), await createPerson()];
    const post = await createPost(api, restaurantId, { userId: null });
    const review = await createReview(await dishOf(post), { by: blocked });
    await block(me, blocked);
    const user = createTestUser({ userId: me.userId });
    const { data } = await api.caller({
      authorization: `Bearer ${user.token}`,
      'x-app-language': 'ja',
    })<{ items: DishMediaEntry[] }>('get', `/v1/dish-media?ids=${post}`);
    expect(data.items[0].dish_reviews.map(({ id }) => id)).not.toContain(
      review,
    );
  });

  it('ほかの利用者のレビューの一覧は、ブロックした人の分を返さない。自分の一覧は、写真だけを差し替えて残す', async () => {
    const { restaurantId } = await openShop(api);
    const [me, author, third] = [
      await createPerson(),
      await createPerson(),
      await createPerson(),
    ];
    const post = await createPost(api, restaurantId, { userId: author.userId });
    const visible = await createPost(api, restaurantId, { userId: null });
    const dishId = await dishOf(post);
    const [ofAuthor, mine, ofThird] = [
      await createReview(dishId, { by: author, on: post }),
      await createReview(dishId, { by: me, on: post }),
      await createReview(dishId, { by: third, on: post }),
    ];
    const listOf = (target: Person, viewer = me) =>
      pageOf(viewer, `/v1/users/${target.userId}/dish-reviews`);
    await expectHiddenWhileBlocked([me, author], async () => {
      const { data, nextCursor } = await listOf(author);
      expect(nextCursor).toBeNull();
      return data.some((one) => one.dish_reviews[0].id === ofAuthor);
    });
    await block(author, me);
    expect((await listOf(author)).data).toEqual([]);
    expect((await listOf(author, author)).data).toHaveLength(1);
    for (const [target, review] of [
      [me, mine],
      [third, ofThird],
    ] as const) {
      const { data } = await listOf(target);
      expect(
        data.map((one) => [one.dish_media.id, one.dish_reviews[0].id]),
      ).toEqual([[visible, review]]);
      expect(data[0].dish_reviews.map(({ id }) => id)).not.toContain(ofAuthor);
    }
  });
});

describe('保存・いいね・食べたい・食べた', () => {
  it.each([
    ['保存', 'save', 'saved-dish-media'],
    ['いいね', 'like', 'liked-dish-media'],
  ])(
    '%sの一覧から項目ごと除く。1 ページの件数と続きの位置は変わらない',
    async (_, action, path) => {
      const { restaurantId } = await openShop(api);
      const [me, blocked] = [await createPerson(), await createPerson()];
      const shown: string[] = [];
      for (let n = 1; n <= 54; n++) {
        const isHidden = n % 6 === 0;
        const id = await createPost(api, restaurantId, {
          userId: isHidden ? blocked.userId : null,
          categoryId: `QP${n}`,
        });
        if (!isHidden) shown.unshift(id);
        const at = new Date(Date.UTC(2026, 1, 1, 0, n));
        if (action === 'like')
          await api.db.dish_media_likes.create({
            data: { dish_media_id: id, user_id: me.userId, created_at: at },
          });
        else await react(me, 'dish_media', id, action, at);
      }
      const list = () => readAll(me, `/v1/users/me/${path}`);
      expect((await list()).sizes).toEqual([42, 12]);
      await block(me, blocked);
      expect(await list()).toEqual({ ids: shown, sizes: [42, 3] });
      await unblock(me, blocked);
      expect((await list()).sizes).toEqual([42, 12]);
    },
  );

  it('ログインしていない利用者のいいねの一覧からも除く', async () => {
    const { restaurantId } = await openShop(api);
    const author = await createPerson();
    const guest = createTestUser({ isAnonymous: true });
    const call = api.caller({ authorization: `Bearer ${guest.token}` });
    const [hidden, shown] = [
      await createPost(api, restaurantId, { userId: author.userId }),
      await createPost(api, restaurantId, { userId: null }),
    ];
    for (const id of [hidden, shown])
      await react(guest, 'dish_media', id, 'like');
    await block(author, guest);
    const { ids } = await readAll({ call }, '/v1/users/me/liked-dish-media');
    expect(ids).toEqual([shown]);
  });

  it('食べたい・食べたは、自分の記録の行を残し、写真だけを出さない。「削除された」とは示さない', async () => {
    const { restaurantId } = await openShop(api);
    const [me, author] = [await createPerson(), await createPerson()];
    const wanted = await createPost(api, restaurantId, {
      userId: author.userId,
      categoryId: 'Q2',
    });
    await api.db.dish_media.updateMany({
      where: { id: wanted },
      data: { thumbnail_path: 'test/of-author.webp' },
    });
    const eaten = await createPost(api, restaurantId, {
      userId: author.userId,
    });
    await react(me, 'dish_media', wanted, 'save');
    const withPhoto = await createReview(await dishOf(eaten), {
      by: me,
      on: eaten,
      at: new Date(Date.UTC(2026, 1, 2)),
    });
    const withoutPhoto = await createReview(await dishOf(eaten), {
      by: me,
      at: new Date(Date.UTC(2026, 1, 1)),
    });
    await expectHiddenWhileBlocked([me, author], async () => {
      const { body } = await me.call('get', '/v1/users/me/dishes');
      const { data } = body.data as QueryMyDishesResponse;
      expect(data.map(({ key }) => key)).toEqual([
        `dish:${await dishOf(wanted)}`,
        `review:${withPhoto}`,
        `review:${withoutPhoto}`,
      ]);
      expect(data.map((one) => one.isOwnMediaDeleted)).toEqual([
        false,
        false,
        false,
      ]);
      const pins = (await me.call('get', '/v1/users/me/dishes/map-pins')).body
        .data as {
        data: {
          counts: object;
          representativeThumbnailUrl: string | null;
          isOwnMediaDeleted: boolean;
        }[];
      };
      expect(pins.data).toMatchObject([
        { counts: { want: 1, eaten: 2 }, isOwnMediaDeleted: false },
      ]);
      const photos = data.map((one) => one.dishMedia?.id ?? null);
      const isShown = photos[0] !== null;
      expect(photos).toEqual(
        isShown ? [wanted, eaten, eaten] : [null, null, null],
      );
      expect(pins.data[0].representativeThumbnailUrl !== null).toBe(isShown);
      return isShown;
    });

    // 写真の無い記録には、表示できる投稿を使う。写真のある記録は、別の写真に差し替えない
    await block(me, author);
    const other = await createPost(api, restaurantId, { userId: null });
    const { body } = await me.call('get', '/v1/users/me/dishes');
    expect(
      (body.data as QueryMyDishesResponse).data.map(
        (one) => one.dishMedia?.id ?? null,
      ),
    ).toEqual([null, null, other]);
  });
});

describe('グループ投票', () => {
  it('候補の投稿を、読む人ごとに除く。保存した候補は、ほかの参加者には表示する', async () => {
    const { restaurantId } = await openShop(api);
    const [host, guest, author] = [
      await createPerson(),
      await createPerson(),
      await createPerson(),
    ];
    const [ofAuthor, imported] = [
      await createPost(api, restaurantId, { userId: author.userId }),
      await createPost(api, restaurantId, { userId: null }),
    ];
    const created = await host.call('post', '/v1/dish-category-group-votes', {
      searchContext: {
        location: { latitude: 35, longitude: 139 },
        radius: 500,
        priceLevels: [],
        localLanguageCode: 'ja',
      },
      candidates: [
        {
          dishCategoryId: 'Q1',
          displayName: '唐揚げ',
          tagline: '',
          imageUrl: 'https://example.com/a.webp',
        },
      ],
    });
    expect(created.status).toBe(201);
    const detail = async ({ call }: Person) =>
      (
        await call(
          'get',
          `/v1/dish-category-group-votes/${created.data.shareToken}`,
        )
      ).data;
    const { session, candidates } = await detail(host);
    const save = async ({ call }: Person) =>
      (
        await call(
          'patch',
          `/v1/dish-category-group-votes/${session.id}/candidates/${candidates[0].id}/dish-media`,
          { dishMediaIds: [ofAuthor, imported] },
        )
      ).data.dishMediaIds;
    expect(await save(host)).toEqual([ofAuthor, imported]);
    await block(author, guest);
    const idsFor = async (person: Person) =>
      (await detail(person)).candidates[0].dishMediaIds;
    expect(await idsFor(guest)).toEqual([imported]);
    expect(await save(guest)).toEqual([imported]);
    expect(await idsFor(host)).toEqual([ofAuthor, imported]);
    await unblock(author, guest);
    expect(await idsFor(guest)).toEqual([ofAuthor, imported]);
  });
});

describe('コメント', () => {
  const comment = async (by: Person, reviewId: string) => {
    const { status } = await by.call(
      'post',
      `/v1/dish-reviews/${reviewId}/comments`,
      { id: randomUUID(), body: 'コメント' },
    );
    return status;
  };
  const countFor = async (person: Person, post: string, reviewId: string) => {
    const { items } = await byIds(person, [post]);
    return items[0].dish_reviews.find(({ id }) => id === reviewId)
      ?.commentCount;
  };

  it('各レビューに、読む人に表示できるコメントの件数を加える。公開の前は 0', async () => {
    const { restaurantId } = await openShop(api);
    const [me, blocked, other] = [
      await createPerson(),
      await createPerson(),
      await createPerson(),
    ];
    const post = await createPost(api, restaurantId, { userId: me.userId });
    const dishId = await dishOf(post);
    const [commented, silent] = [
      await createReview(dishId, { by: me, on: post }),
      await createReview(dishId, { by: other }),
    ];
    expect(await countFor(me, post, commented)).toBe(0);
    for (const by of [blocked, other, me])
      expect(await comment(by, commented)).toBe(201);
    expect(await countFor(me, post, commented)).toBe(3);
    expect(await countFor(me, post, silent)).toBe(0);
    await block(blocked, me);
    expect(await countFor(me, post, commented)).toBe(2);
    expect(await countFor(other, post, commented)).toBe(3);

    // レビューを差し替えて返す一覧にも、同じ件数を入れる
    const { data } = await pageOf(me, `/v1/users/${me.userId}/dish-reviews`);
    expect(data[0].dish_reviews[0]).toMatchObject({
      id: commented,
      commentCount: 2,
    });
    isPublic.mockResolvedValue(false);
    expect(await countFor(me, post, commented)).toBe(0);
  });

  it('ブロックした人のレビューのコメントは、削除されたレビューと同じ応答にする', async () => {
    const { restaurantId } = await openShop(api);
    const [me, author] = [await createPerson(), await createPerson()];
    const post = await createPost(api, restaurantId, { userId: author.userId });
    const review = await createReview(await dishOf(post), {
      by: author,
      on: post,
    });
    const path = `/v1/dish-reviews/${review}/comments`;
    await expectHiddenWhileBlocked([me, author], async () => {
      const { status } = await me.call('get', path);
      expect([200, 404]).toContain(status);
      return status === 200;
    });
    await block(author, me);
    expect(await comment(me, review)).toBe(404);
    expect((await author.call('get', path)).status).toBe(200);
  });
});

describe('通知', () => {
  const noticesOf = async ({ call }: Person, query = '') =>
    (await call('get', `/v1/notifications${query}`)).body.data as {
      data: NotificationItem[];
      nextCursor: string | null;
    };
  const unreadOf = async ({ call }: Person) =>
    (await call<{ unread: number }>('get', '/v1/notifications/unread-count'))
      .data.unread;
  /** 一覧の件数と未読の件数が同じことを確かめ、種別と人を返す */
  const summaryOf = async (person: Person) => {
    const { data } = await noticesOf(person);
    expect(await unreadOf(person)).toBe(data.length);
    return data.map(({ notification, actors }) => {
      expect(notification.actor_ids).toEqual(actors.map(({ id }) => id));
      return [notification.action_type, ...notification.actor_ids];
    });
  };
  const notify = (
    actor: Person,
    [targetTable, targetId]: readonly [
      NotificationJobPayload['targetTable'],
      string,
    ],
    actionType: NotificationJobPayload['actionType'] = 'like',
  ) =>
    api.get(CloudTasksService).enqueueNotification({
      actionType,
      targetTable,
      targetId,
      actorId: actor.userId,
      idempotencyKey: `${targetTable}:${actionType}:${targetId}`,
    });

  async function posted(shop?: Shop) {
    const { restaurantId } = shop ?? (await openShop(api));
    const me = await createPerson();
    const post = await createPost(api, restaurantId, { userId: me.userId });
    const review = await createReview(await dishOf(post), { by: me, on: post });
    return { me, post, review, restaurantId };
  }

  it('まとめ表示からブロックした人を除き、全員が該当する通知は、一覧にも未読にも出さない', async () => {
    const { me, post, review } = await posted();
    const [a, b] = [await createPerson(), await createPerson()];
    await notify(a, ['dish_media', post]);
    await notify(b, ['dish_media', post]);
    await notify(b, ['dish_reviews', review]);
    const everyone = [
      ['like', b.userId],
      ['like', b.userId, a.userId],
    ];
    expect(await summaryOf(me)).toEqual(everyone);
    for (const [by, target] of [
      [me, b],
      [b, me],
    ] as const) {
      await block(by, target);
      expect(await summaryOf(me)).toEqual([['like', a.userId]]);
      await unblock(by, target);
      expect(await summaryOf(me)).toEqual(everyone);
    }
    await block(me, a);
    await block(me, b);
    expect(await summaryOf(me)).toEqual([]);
  });

  it('1 ページの件数を減らさず、続きの位置も重複・欠落しない', async () => {
    const { me, restaurantId } = await posted();
    const [shown, hidden] = [await createPerson(), await createPerson()];
    const expected: string[] = [];
    for (let n = 1; n <= 9; n++) {
      const id = await createPost(api, restaurantId, {
        userId: me.userId,
        categoryId: `QP${n}`,
      });
      await notify(n % 2 ? shown : hidden, ['dish_media', id]);
      if (n % 2) expected.unshift(id);
    }
    await block(hidden, me);
    const ids: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    do {
      const page = await noticesOf(
        me,
        `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      ids.push(...page.data.map(({ notification }) => notification.target_id));
      sizes.push(page.data.length);
      cursor = page.nextCursor;
    } while (cursor && sizes.length < 9);
    expect({ ids, sizes }).toEqual({ ids: expected, sizes: [2, 2, 1] });
    expect(await unreadOf(me)).toBe(5);
  });

  it('ブロックした人のいいね・保存・投票・コメントでは、通知を作らず、プッシュ通知も送らない', async () => {
    const { me, post, review } = await posted();
    const [blocked, other] = [await createPerson(), await createPerson()];
    const vote = await api.db.dish_category_group_vote_sessions.create({
      data: {
        host_user_id: me.userId,
        share_token: randomUUID(),
        search_context: {},
      },
    });
    const send = async (actor: Person) => {
      await notify(actor, ['dish_media', post]);
      await notify(actor, ['dish_media', post], 'save');
      await notify(actor, ['dish_reviews', review]);
      await notify(
        actor,
        ['dish_category_group_vote_sessions', vote.id],
        'vote',
      );
      await actor.call('post', `/v1/dish-reviews/${review}/comments`, {
        id: randomUUID(),
        body: 'コメント',
      });
    };
    for (const [by, target] of [
      [me, blocked],
      [blocked, me],
    ] as const) {
      await block(by, target);
      await send(blocked);
      expect(push).not.toHaveBeenCalled();
      expect(await summaryOf(me)).toEqual([]);
      await unblock(by, target);
      // 取り消した後も、ブロック中の反応は通知に残っていない
      expect(await summaryOf(me)).toEqual([]);
    }
    await send(other);
    expect(push).toHaveBeenCalledTimes(5);
    expect((await summaryOf(me)).map(([kind]) => kind)).toEqual([
      'comment',
      'vote',
      'like',
      'save',
      'like',
    ]);
  });

  it('写真かレビューがブロックした人のものの場合は、「削除された」と示さずに項目ごと除き、プッシュ通知も送らない', async () => {
    const { restaurantId } = await openShop(api);
    const [me, author, other] = [
      await createPerson(),
      await createPerson(),
      await createPerson(),
    ];
    const post = await createPost(api, restaurantId, { userId: author.userId });
    const dishId = await dishOf(post);
    const mine = await createReview(dishId, { by: me, on: post });
    const ofAuthor = await createReview(dishId, { by: author });
    await notify(other, ['dish_reviews', mine]);
    const question = randomUUID();
    await me.call('post', `/v1/dish-reviews/${ofAuthor}/comments`, {
      id: question,
      body: '質問',
    });
    const answer = () =>
      other.call('post', `/v1/dish-reviews/${ofAuthor}/comments`, {
        id: randomUUID(),
        body: '返信',
        parentCommentId: question,
      });
    await answer();
    const before = [
      ['reply', other.userId],
      ['like', other.userId],
    ];
    expect(await summaryOf(me)).toEqual(before);
    await block(author, me);
    expect(await summaryOf(me)).toEqual([]);
    push.mockClear();
    await answer();
    await notify(await createPerson(), ['dish_reviews', mine]);
    expect(push.mock.calls.map(([userId]) => userId as string)).not.toContain(
      me.userId,
    );
    await unblock(author, me);
    expect((await summaryOf(me)).map(([kind]) => kind)).toEqual([
      'like',
      'reply',
    ]);
  });

  it('店舗の返信の通知は、ブロックの対象にしない。返信したレビューの写真が、ブロックした人のものでも残す', async () => {
    const { restaurantId } = await openShop(api);
    const [me, author] = [await createPerson(), await createPerson()];
    const post = await createPost(api, restaurantId, { userId: author.userId });
    const [mine, ofAuthor] = [
      await createReview(await dishOf(post), { by: me, on: post }),
      await createReview(await dishOf(post), { by: author, on: post }),
    ];
    const notices = await api
      .get(ModuleRef)
      .resolve(NotificationsRepository, undefined, { strict: false });
    for (const [reviewId, kind] of [
      [mine, 'store_reply'],
      [ofAuthor, 'reply'],
    ] as const) {
      const comment = await api.db.dish_review_comments.create({
        data: {
          dish_review_id: reviewId,
          owner_store_id: randomUUID(),
          body: '返信',
          written_by: randomUUID(),
        },
      });
      await notices.createNotice(me.userId, {
        action_type: kind,
        target_table: 'dish_review_comments',
        target_id: comment.id,
        idempotency_key: randomUUID(),
      });
    }
    expect(await summaryOf(me)).toEqual([['reply'], ['store_reply']]);
    await block(author, me);
    expect(await summaryOf(me)).toEqual([['store_reply']]);
  });

  it('相手のいない通知は、ブロックの有無に関係なく表示する', async () => {
    const { me } = await posted();
    await block(me, await createPerson());
    const { id } = await api.db.notifications.create({
      data: {
        action_type: 'reward_confirmed',
        target_table: 'rewards',
        target_id: randomUUID(),
        actor_ids: [],
        idempotency_key: randomUUID(),
      },
    });
    await api.db.notification_recipients.create({
      data: {
        notification_id: id,
        recipient_id: me.userId,
        thread_updated_at: new Date(),
      },
    });
    expect(await summaryOf(me)).toEqual([['reward_confirmed']]);
  });
});

describe('問い合わせの回数', () => {
  it('ブロックの関係は 1 回の要求につき 1 回だけ読み、コメントの件数は 1 回の応答につき 1 回だけ数える', async () => {
    const { restaurantId } = await openShop(api);
    const [me, author] = [await createPerson(), await createPerson()];
    const post = await createPost(api, restaurantId, { userId: me.userId });
    await createReview(await dishOf(post), { by: me, on: post });
    await block(me, author);
    const blocks = jest.spyOn(userBlocks, 'findBlockedUserIds');
    const counts = jest.spyOn(comments, 'countShownComments');
    for (const path of [
      `/v1/dish-media?ids=${post}`,
      `/v1/restaurants/${restaurantId}/dish-media`,
      `/v1/users/${me.userId}/dish-reviews`,
      '/v1/users/me/dishes',
      '/v1/notifications',
    ]) {
      blocks.mockClear();
      counts.mockClear();
      expect((await me.call('get', path)).status).toBe(200);
      expect([path, blocks.mock.calls.length]).toEqual([path, 1]);
      expect(counts.mock.calls.length).toBeLessThanOrEqual(1);
    }
    blocks.mockClear();
    await searchAt(me, restaurantId);
    expect(blocks).toHaveBeenCalledTimes(1);
  });
});

describe('無害な記録', () => {
  it('自分自身・存在しない相手・利用者でない ID のブロックは、表示に影響しない', async () => {
    const { restaurantId } = await openShop(api);
    const me = await createPerson();
    const [mine, imported] = [
      await createPost(api, restaurantId, { userId: me.userId }),
      await createPost(api, restaurantId, { userId: null, categoryId: 'Q2' }),
    ];
    await block(me, me);
    await block(me, { userId: randomUUID() });
    await block(me, { userId: 'not-a-user-id' });
    expect(idsOf(await searchAt(me, restaurantId))).toEqual([mine]);
    expect(idsOf((await byIds(me, [mine, imported])).items)).toEqual([
      mine,
      imported,
    ]);
    expect((await noticesOfMe(me)).status).toBe(200);
  });
  const noticesOfMe = ({ call }: Person) => call('get', '/v1/notifications');

  it('ブロックに関係しない利用者と、ログインしていない利用者の表示は変わらない', async () => {
    const { restaurantId } = await openShop(api);
    const [a, b, c] = [
      await createPerson(),
      await createPerson(),
      await createPerson(),
    ];
    const post = await createPost(api, restaurantId, { userId: a.userId });
    await block(a, b);
    for (const call of [c.call, visitorOf(api)]) {
      expect(idsOf(await searchAt({ call }, restaurantId))).toEqual([post]);
      expect((await byIds({ call }, [post])).notFound).toEqual([]);
    }
  });
});
