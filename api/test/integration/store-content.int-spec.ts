import { randomUUID } from 'node:crypto';
import type { DishCardMedia, RestaurantDishes } from '@shared/contracts/dishes';
import type { InboxList } from '@shared/contracts/inbox';
import type {
  PublicNews,
  PublicPhotos,
  PublicReply,
  PublicVideo,
} from '@shared/contracts/menus';
import type { NewsList, StoreNews } from '@shared/contracts/storeNews';
import type {
  GuestPostPage,
  SocialAccount,
  SocialAccountList,
  StoreVideo,
  VideoList,
  VideoPreview,
} from '@shared/contracts/storeVideos';
import type {
  StoreReply,
  StoreReport,
  StoreReportList,
  VoicePage,
  VoiceSummary,
} from '@shared/contracts/voices';
import sharp = require('sharp');
import { RemoteConfigService } from '../../src/core/remote-config/remote-config.service';
import { SnsOembedService } from '../../src/v1/dish-media-imports/sns-oembed.service';
import { StoreReportsService } from '../../src/v1/business/content/store-reports.service';
import { startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  changeDish,
  createTestCategories,
  newDishes,
  openShop,
} from './support/menu';
import {
  createTestRestaurant,
  passSecondFactor,
  type TestStore,
} from './support/store';

const DAY_MS = 86_400_000;
type Post = {
  title?: string;
  authorUrl?: string;
  playback?: 'playable' | 'not_playable';
};

let api: TestApi;
let fetchMetadata: jest.SpyInstance;
const guest = () => createTestUser({ isAnonymous: true });
const publicGet = async <T>(path: string) =>
  (
    await api.caller({ authorization: `Bearer ${guest().token}` })<T>(
      'get',
      path,
    )
  ).data;

const linkedStore = (isVerified = true) => openShop(api, isVerified);
/** 公開中の唐揚げを登録する */
const publishedDishes = async (store: TestStore, names: readonly string[]) =>
  (
    await newDishes(
      store,
      names.map((name) => ({ name })),
    )
  ).map((item) => item.id);
/** 返信を一般向けに公開した後の状態にする。既定では公開しない（review-comments.int-spec.ts） */
const publishReplies = () => {
  const setting = jest
    .spyOn(api.get(RemoteConfigService), 'areReviewCommentsPublic')
    .mockResolvedValue(true);
  return () => setting.mockRestore();
};
/** 料理ごとの、一般向けに表示する素材の ID */
async function mediaOfDish(restaurantId: string, itemId: string) {
  const { items } = await publicGet<DishCardMedia>(
    `/v1/restaurants/${restaurantId}/dishes/item-${itemId}/media`,
  );
  return items?.map(({ entry }) => entry.dish_media.id) ?? [];
}
/** 投稿先への問い合わせの応答だけを置き換える */
const nextPost = ({ title, authorUrl, playback }: Post = {}) =>
  fetchMetadata.mockResolvedValue({
    status: 'ok',
    metadata: {
      title: title ?? '炭火で焼いた鶏もも',
      description: null,
      authorName: '投稿者',
      authorUrl: authorUrl ?? 'https://www.tiktok.com/@mihon_sakaba',
      thumbnailUrl: null,
      extractedTexts: [],
    },
    playback:
      playback === 'not_playable'
        ? { status: 'not_playable', reason: 'embedding_disabled' }
        : { status: 'playable' },
  });
let videoNo = 7_000_000_000_000_000_000n;
const newUrl = () =>
  `https://www.tiktok.com/@mihon_sakaba/video/${(videoNo += 1n)}`;
const addVideo = (store: TestStore, body: object) =>
  store.manager.call<StoreVideo>('post', store.path('/videos'), body);

async function createUser(name: string, isDeleted = false): Promise<string> {
  const id = randomUUID();
  await api.db.users.create({
    data: {
      id,
      display_name: name,
      username: `u_${id.slice(0, 8)}`,
      preferred_locale: 'ja',
      deleted_at: isDeleted ? new Date() : null,
    },
  });
  return id;
}
async function dishOf(restaurantId: string): Promise<string> {
  const dish = await api.db.dishes.upsert({
    where: {
      restaurant_id_category_id: {
        restaurant_id: restaurantId,
        category_id: 'Q1',
      },
    },
    create: { restaurant_id: restaurantId, category_id: 'Q1' },
    update: {},
  });
  return dish.id;
}
async function createPost(restaurantId: string, userId: string | null) {
  const row = await api.db.dish_media.create({
    data: {
      dish_id: await dishOf(restaurantId),
      user_id: userId,
      media_type: 'image',
      media_path: 'test/post.webp',
      thumbnail_path: '',
      media_processing_status: 'completed',
      thumbnail_processing_status: 'completed',
    },
  });
  return row.id;
}
async function createReview(
  restaurantId: string,
  userId: string | null,
  rating: number,
  mediaId: string | null = null,
) {
  const row = await api.db.dish_reviews.create({
    data: {
      dish_id: await dishOf(restaurantId),
      comment: `${rating}点の感想`,
      original_language_code: 'ja',
      user_id: userId,
      imported_user_name: userId ? null : '取り込んだ人',
      rating,
      created_dish_media_id: mediaId,
    },
  });
  return row.id;
}
const report = (
  restaurantId: string,
  field = 'name',
  proposedValue = '新店名',
) =>
  api.caller({ authorization: `Bearer ${guest().token}` })<{
    reportId: string;
  }>('post', '/v1/restaurant-reports', {
    restaurantId,
    field,
    ...(field === 'closed' ? {} : { proposedValue }),
  });

beforeAll(async () => {
  api = await startTestApi();
  await createTestCategories(api);
  fetchMetadata = jest.spyOn(api.get(SnsOembedService), 'fetchMetadata');
});
beforeEach(() => nextPost());
afterAll(() => api.close());

describe('動画を店舗ページに掲載する', () => {
  it('URL から登録し、料理に関連付けると、店舗ページとその料理に表示する', async () => {
    const { store, restaurantId } = await linkedStore();
    const [karaage] = await publishedDishes(store, ['鶏もも', '枝豆']);
    const url = newUrl();
    const preview = await store.manager.call<VideoPreview>(
      'post',
      store.path('/videos/preview'),
      { url },
    );
    expect(preview.data).toMatchObject({
      provider: 'tiktok',
      suggestedItemIds: [karaage],
      isAdded: false,
      playback: 'playable',
    });
    expect(await api.db.dish_media.count()).toBe(0);

    const added = await addVideo(store, { url, menuItemIds: [karaage] });
    expect(added.status).toBe(201);
    expect(added.data).toMatchObject({
      draftReason: null,
      dishName: '唐揚げ',
      menuItemIds: [karaage],
    });
    // 担当者の «食べたい» には追加しない
    expect(await api.db.reactions.count()).toBe(0);

    const videos = await publicGet<PublicVideo[]>(
      `/v1/restaurants/${restaurantId}/videos`,
    );
    expect(videos).toEqual([
      { dishMediaId: added.data.id, menuItemIds: [karaage] },
    ]);
    expect(await mediaOfDish(restaurantId, karaage)).toEqual([added.data.id]);
  });

  it('同じ投稿を再度登録しても 1 件のまま。料理との関連付けは追加される', async () => {
    const { store } = await linkedStore();
    const [first, second] = await publishedDishes(store, ['鶏もも', '枝豆']);
    const url = newUrl();
    await addVideo(store, { url, menuItemIds: [first] });
    const again = await addVideo(store, { url, menuItemIds: [second] });
    expect(again.data.menuItemIds.toSorted()).toEqual(
      [first, second].toSorted(),
    );
    const { data } = await store.manager.call<VideoList>(
      'get',
      store.path('/videos'),
    );
    expect(data.videos).toHaveLength(1);
    expect(data.menuItems).toHaveLength(2);
  });

  it('再生できない投稿・削除された投稿は、店舗ページにも料理にも表示しない', async () => {
    const { store, restaurantId } = await linkedStore();
    const [item] = await publishedDishes(store, ['鶏もも']);
    const shown = await addVideo(store, { url: newUrl(), menuItemIds: [item] });
    nextPost({ playback: 'not_playable' });
    const broken = await addVideo(store, {
      url: newUrl(),
      menuItemIds: [item],
    });
    expect(broken.data.playback).toBe('not_playable');
    nextPost();
    const deleted = await addVideo(store, {
      url: newUrl(),
      menuItemIds: [item],
    });
    await api.db.dish_media.update({
      where: { id: deleted.data.id },
      data: { deleted_at: new Date() },
    });

    const videos = await publicGet<PublicVideo[]>(
      `/v1/restaurants/${restaurantId}/videos`,
    );
    expect(videos.map((video) => video.dishMediaId)).toEqual([shown.data.id]);
    expect(await mediaOfDish(restaurantId, item)).toEqual([shown.data.id]);
  });

  it('追加した投稿を新しい順に表示する。外すと、店舗ページと料理の両方に表示されなくなる', async () => {
    const { store, restaurantId } = await linkedStore();
    const [item] = await publishedDishes(store, ['鶏もも']);
    const first = await addVideo(store, { url: newUrl(), menuItemIds: [item] });
    const url = newUrl();
    const second = await addVideo(store, { url, menuItemIds: [item] });
    const ids = async () =>
      (
        await publicGet<PublicVideo[]>(`/v1/restaurants/${restaurantId}/videos`)
      ).map((video) => video.dishMediaId);
    expect(await ids()).toEqual([second.data.id, first.data.id]);

    const removed = await store.manager.call(
      'delete',
      store.path(`/videos/${second.data.id}`),
    );
    expect(removed.status).toBe(204);
    expect(await ids()).toEqual([first.data.id]);
    expect(await mediaOfDish(restaurantId, item)).toEqual([first.data.id]);
    // 追加し直すと、同じ投稿の行が表示に戻る
    expect(
      (await addVideo(store, { url, dishCategoryId: 'Q1' })).data,
    ).toMatchObject({
      id: second.data.id,
      menuItemIds: [],
    });
    expect(await ids()).toEqual([second.data.id, first.data.id]);
  });

  it('関連付ける料理を入れ替える。どの料理からも外した投稿は、店舗が追加した投稿ではなくなる', async () => {
    const { store, restaurantId } = await linkedStore();
    const [first, second] = await publishedDishes(store, ['鶏もも', '手羽']);
    const { data: added } = await addVideo(store, {
      url: newUrl(),
      menuItemIds: [first],
    });
    const choose = (menuItemIds: string[]) =>
      store.manager.call<StoreVideo | null>(
        'patch',
        store.path(`/videos/${added.id}`),
        { menuItemIds },
      );
    expect((await choose([second])).data).toMatchObject({
      id: added.id,
      menuItemIds: [second],
    });
    expect(await mediaOfDish(restaurantId, first)).toEqual([]);
    expect(await mediaOfDish(restaurantId, second)).toEqual([added.id]);
    expect((await choose([])).status).toBe(200);
    expect(await publicGet(`/v1/restaurants/${restaurantId}/videos`)).toEqual(
      [],
    );
    expect((await choose([first])).status).toBe(404);
  });

  it('料理と異なる種類の投稿は、その料理に関連付けられない', async () => {
    const { store } = await linkedStore();
    const [karaage, yakitori] = await newDishes(store, [
      { name: '鶏もも' },
      { name: '串の盛り合わせ', dishCategoryId: 'Q2' },
    ]);
    const mixed = await addVideo(store, {
      url: newUrl(),
      menuItemIds: [karaage.id, yakitori.id],
    });
    expect([mixed.status, mixed.code]).toEqual([422, 'CATEGORY_MISMATCH']);
    const url = newUrl();
    const added = await addVideo(store, { url, menuItemIds: [karaage.id] });
    const changed = await store.manager.call(
      'patch',
      store.path(`/videos/${added.data.id}`),
      { menuItemIds: [yakitori.id] },
    );
    expect(changed.code).toBe('CATEGORY_MISMATCH');
  });

  it('料理の種類が決まらない投稿・対応していない URL は、理由を返して拒否する', async () => {
    const { store } = await linkedStore();
    nextPost({ title: 'こんばんは' });
    const noDish = await addVideo(store, { url: newUrl() });
    expect([noDish.status, noDish.code]).toEqual([
      422,
      'DISH_CATEGORY_REQUIRED',
    ]);
    const chosen = await addVideo(store, {
      url: newUrl(),
      dishCategoryId: 'Q2',
    });
    expect(chosen.data.dishName).toBe('焼き鳥');
    const other = await addVideo(store, { url: 'https://example.com/a' });
    expect([other.status, other.code]).toEqual([422, 'VIDEO_NOT_SUPPORTED']);
  });

  it('ほかの店舗の料理・動画は変更できない', async () => {
    const [{ store }, { store: other }] = [
      await linkedStore(),
      await linkedStore(),
    ];
    const [item] = await publishedDishes(other, ['鶏もも']);
    expect(
      (await addVideo(store, { url: newUrl(), menuItemIds: [item] })).status,
    ).toBe(404);
    const theirs = await addVideo(other, {
      url: newUrl(),
      menuItemIds: [item],
    });
    const reply = await store.manager.call(
      'patch',
      store.path(`/videos/${theirs.data.id}`),
      { menuItemIds: [] },
    );
    expect(reply.status).toBe(404);
    expect(
      (
        await store.manager.call(
          'delete',
          store.path(`/videos/${theirs.data.id}`),
        )
      ).status,
    ).toBe(404);
  });
});

describe('お客様の投稿の一覧', () => {
  it('投稿者のいる投稿だけを新しい順に返す。料理に付けても、お客様の投稿のまま変わらない', async () => {
    const { store, restaurantId } = await linkedStore();
    const user = await createUser('ゲスト');
    const posts: string[] = [];
    for (let n = 0; n < 3; n += 1)
      posts.push(await createPost(restaurantId, user));
    await createPost(restaurantId, null);
    await createPost(restaurantId, await createUser('退会した人', true));
    const list = async (query = '') =>
      (
        await store.manager.call<GuestPostPage>(
          'get',
          store.path(`/videos/guest-posts${query}`),
        )
      ).data;
    const first = await list('?limit=2');
    const rest = await list(`?limit=2&cursor=${first.nextCursor}`);
    expect(
      [...first.items, ...rest.items].map((post) => post.id).toSorted(),
    ).toEqual(posts.toSorted());
    expect(rest.nextCursor).toBeNull();

    const [item] = await publishedDishes(store, ['鶏もも']);
    const link = (postId: string) =>
      store.manager.call(
        'put',
        store.path(`/menu-items/${item}/posts/${postId}`),
      );
    expect((await link(posts[0])).status).toBe(204);
    expect(await mediaOfDish(restaurantId, item)).toContain(posts[0]);
    expect((await list()).items).toHaveLength(3);

    // 店舗が追加した投稿は、お客様の投稿の一覧に含めない
    await addVideo(store, { url: newUrl(), menuItemIds: [item] });
    expect((await list()).items).toHaveLength(3);

    const elsewhere = await createPost(
      await createTestRestaurant(api, 'ほかの店'),
      user,
    );
    expect((await link(elsewhere)).status).toBe(404);
  });
});

describe('店舗が料理を付けた、お客様の投稿', () => {
  const videosOf = async (store: TestStore) =>
    (await store.manager.call<VideoList>('get', store.path('/videos'))).data
      .videos;
  const link = (
    store: TestStore,
    item: string,
    postId: string,
    method: 'put' | 'delete' = 'put',
  ) =>
    store.manager.call(
      method,
      store.path(`/menu-items/${item}/posts/${postId}`),
    );

  it('店舗の一覧に、店舗が追加した投稿と区別して返す。関連付けを取り消すと一覧から外れ、お客様の投稿は残る', async () => {
    const { store, restaurantId } = await linkedStore();
    const [first, second] = await publishedDishes(store, ['鶏もも', '手羽']);
    const post = await createPost(restaurantId, await createUser('ゲスト'));
    await createPost(restaurantId, await createUser('別のゲスト'));
    const added = await addVideo(store, {
      url: newUrl(),
      menuItemIds: [first],
    });
    expect(added.data.isGuestPost).toBe(false);
    expect(await videosOf(store)).toMatchObject([{ id: added.data.id }]);

    for (const item of [first, second])
      expect((await link(store, item, post)).status).toBe(204);
    const listed = await videosOf(store);
    expect(listed).toMatchObject([
      { id: added.data.id, isGuestPost: false },
      { id: post, isGuestPost: true, draftReason: null },
    ]);
    expect(listed[1].menuItemIds.toSorted()).toEqual(
      [first, second].toSorted(),
    );

    // 店舗が追加した投稿ではないため、削除と、PATCH による入れ替えはできない
    for (const [method, body] of [
      ['delete', undefined],
      ['patch', { menuItemIds: [] }],
    ] as const)
      expect(
        (await store.manager.call(method, store.path(`/videos/${post}`), body))
          .status,
      ).toBe(404);

    expect((await link(store, second, post, 'delete')).status).toBe(204);
    expect(await videosOf(store)).toMatchObject([
      { id: added.data.id },
      { id: post, menuItemIds: [first] },
    ]);
    expect((await link(store, first, post, 'delete')).status).toBe(204);
    expect(await videosOf(store)).toMatchObject([{ id: added.data.id }]);
    const { data: guests } = await store.manager.call<GuestPostPage>(
      'get',
      store.path('/videos/guest-posts'),
    );
    expect(guests.items.map(({ id }) => id)).toContain(post);
  });

  it('投稿者が選択した関連付け、削除した料理、退会した人の投稿は含めない', async () => {
    const { store, restaurantId } = await linkedStore();
    const [item, deleted] = await publishedDishes(store, ['鶏もも', '手羽']);
    const [leaver, author, guest] = [
      await createUser('退会する人'),
      await createUser('投稿者'),
      await createUser('ゲスト'),
    ];
    const byLeaver = await createPost(restaurantId, leaver);
    const byAuthor = await createPost(restaurantId, author);
    const ofDeleted = await createPost(restaurantId, guest);
    await link(store, item, byLeaver);
    await link(store, deleted, ofDeleted);
    await api.db.restaurant_menu_item_media.create({
      data: {
        menu_item_id: item,
        dish_media_id: byAuthor,
        kind: 'author_post',
        linked_by: author,
      },
    });
    expect((await videosOf(store)).map(({ id }) => id).toSorted()).toEqual(
      [byLeaver, ofDeleted].toSorted(),
    );
    await api.db.users.update({
      where: { id: leaver },
      data: { deleted_at: new Date() },
    });
    await changeDish(store, deleted, { isDeleted: true });
    expect(await videosOf(store)).toEqual([]);
  });

  it('料理の種類を変えると、変えた料理の関連付けは返さない。種類を戻すと、関連付けも戻る', async () => {
    const { store, restaurantId } = await linkedStore();
    const [first, second] = await publishedDishes(store, ['鶏もも', '手羽']);
    const post = await createPost(restaurantId, await createUser('ゲスト'));
    for (const item of [first, second]) await link(store, item, post);
    await changeDish(store, second, { dishCategoryId: 'Q2' });
    expect(await videosOf(store)).toMatchObject([
      { id: post, menuItemIds: [first] },
    ]);
    await changeDish(store, first, { dishCategoryId: 'Q2' });
    expect(await videosOf(store)).toEqual([]);
    await changeDish(store, first, { dishCategoryId: 'Q1' });
    expect(await videosOf(store)).toMatchObject([
      { id: post, menuItemIds: [first] },
    ]);
  });
});

describe('店舗の SNS アカウント', () => {
  const add = (store: TestStore, account: string) =>
    store.manager.call<SocialAccount>('post', store.path('/social-accounts'), {
      platform: 'tiktok',
      account,
    });
  const remove = (store: TestStore, { platform, url }: SocialAccount) =>
    store.manager.call(
      'delete',
      store.path(
        `/social-accounts?${new URLSearchParams({ platform, url }).toString()}`,
      ),
    );
  const accounts = async (store: TestStore) =>
    (
      await store.manager.call<SocialAccountList>(
        'get',
        store.path('/social-accounts'),
      )
    ).data.accounts;
  const linksOf = (restaurantId: string) =>
    api.db.restaurant_links.findMany({
      where: { restaurant_id: restaurantId, kind: 'tiktok' },
      orderBy: { created_at: 'asc' },
      select: { value: true, source: true, hidden_at: true },
    });

  it('確認の手続きなしで店舗ページのリンクになる。大文字と小文字の違いは同じアカウントとする', async () => {
    const { store, restaurantId } = await linkedStore();
    expect((await add(store, 'https://example.com/x')).code).toBe(
      'SOCIAL_ACCOUNT_INVALID',
    );
    const { data: account } = await add(store, '@Mihon_Sakaba');
    expect(account).toMatchObject({
      platform: 'tiktok',
      handle: 'Mihon_Sakaba',
    });
    await add(store, 'https://www.tiktok.com/@mihon_sakaba');
    expect(await accounts(store)).toHaveLength(1);
    expect(await linksOf(restaurantId)).toMatchObject([
      { value: account.url, source: 'owner', hidden_at: null },
    ]);
  });

  it('店舗情報の変更を許可された人だけが、一覧の表示と変更を行える。メニューの変更の権限とは分ける', async () => {
    const { store } = await linkedStore();
    const setAllowed = (permission: string, allowed: boolean) =>
      api.db.role_permission_overrides.create({
        data: {
          organization_id: store.organizationId,
          role: 'manager',
          permission,
          allowed,
          updated_by: store.owner.userId,
        },
      });
    await setAllowed('menu:write', false);
    const { data: account } = await add(store, '@mihon_sakaba');
    expect(await accounts(store)).toMatchObject([{ handle: 'mihon_sakaba' }]);
    expect(
      (await store.manager.call('get', store.path('/videos'))).status,
    ).toBe(403);
    await setAllowed('store_profile:write', false);
    expect(
      (await store.manager.call('get', store.path('/social-accounts'))).status,
    ).toBe(403);
    expect((await add(store, '@other')).status).toBe(403);
    expect((await remove(store, account)).status).toBe(403);
  });

  it('外したアカウントは、行を残して非表示にする。登録し直すと表示に戻る', async () => {
    const { store, restaurantId } = await linkedStore();
    const { data: account } = await add(store, '@mihon_sakaba');
    expect((await remove(store, account)).status).toBe(204);
    expect(await accounts(store)).toEqual([]);
    expect(await linksOf(restaurantId)).toMatchObject([
      { source: 'owner', hidden_at: expect.any(Date) as Date },
    ]);
    expect((await remove(store, account)).status).toBe(404);
    await add(store, '@mihon_sakaba');
    expect(await linksOf(restaurantId)).toMatchObject([{ hidden_at: null }]);
  });

  it('公開データの SNS も外せる。外した記録があるため、公開データを取り込み直しても表示しない（番号 337）', async () => {
    const { store, restaurantId } = await linkedStore();
    const url = 'https://www.tiktok.com/@from_open_data';
    await api.db.restaurant_links.create({
      data: {
        restaurant_id: restaurantId,
        kind: 'tiktok',
        value: url,
        source: 'open_data',
      },
    });
    const [account] = await accounts(store);
    expect(account).toMatchObject({ url, handle: 'from_open_data' });
    expect((await remove(store, account)).status).toBe(204);
    expect(await accounts(store)).toEqual([]);
    expect(await linksOf(restaurantId)).toMatchObject([
      { value: url, source: 'owner', hidden_at: expect.any(Date) as Date },
    ]);
  });
});

describe('店舗ページの非公開', () => {
  let restoreSetting: () => void;
  beforeAll(() => {
    restoreSetting = publishReplies();
  });
  afterAll(() => restoreSetting());

  it('非公開の間は、店舗が登録した内容をどの一般向け API も返さない。ネット予約は停止しない', async () => {
    const { store, restaurantId } = await linkedStore();
    await passSecondFactor(api, store.owner);
    const setVisible = async (isPublished: boolean) => {
      const { status } = await store.owner.call(
        'put',
        store.path('/page/visibility'),
        { isPublished },
      );
      expect(status).toBe(204);
    };
    await publishedDishes(store, ['鶏もも']);
    const photo = await api.caller({
      authorization: `Bearer ${store.manager.token}`,
      'content-type': 'image/jpeg',
    })(
      'post',
      store.path(`/photos?id=${randomUUID()}&kind=interior`),
      await sharp({
        create: { width: 1600, height: 1200, channels: 3, background: '#a33' },
      })
        .jpeg()
        .toBuffer(),
    );
    expect(photo.status).toBe(201);
    const posted = await store.manager.call('post', store.path('/news'), {
      id: randomUUID(),
      title: '年末年始の営業',
      body: null,
      startsMs: Date.now() - DAY_MS,
      endsMs: Date.now() + DAY_MS,
      isPublished: true,
    });
    expect(posted.status).toBe(201);
    expect(
      (await addVideo(store, { url: newUrl(), dishCategoryId: 'Q1' })).status,
    ).toBe(201);
    const review = await createReview(restaurantId, await createUser('A'), 4);
    await store.manager.call(
      'put',
      store.path(`/voices/review/${review}/reply`),
      {
        body: 'ありがとうございます。',
      },
    );

    const read = <T>(name: string) =>
      publicGet<T>(`/v1/restaurants/${restaurantId}/${name}`);
    const counts = async () => {
      const photos = await read<PublicPhotos>('photos');
      return {
        dishes: (await read<RestaurantDishes>('dishes')).priceList.length,
        photos: photos.photos.length + (photos.cover ? 1 : 0),
        news: (await read<PublicNews[]>('news')).length,
        videos: (await read<PublicVideo[]>('videos')).length,
        replies: (await read<PublicReply[]>('replies')).length,
      };
    };
    const shown = { dishes: 1, photos: 1, news: 1, videos: 1, replies: 1 };
    expect(await counts()).toEqual(shown);
    await setVisible(false);
    expect(await counts()).toEqual({
      dishes: 0,
      photos: 0,
      news: 0,
      videos: 0,
      replies: 0,
    });
    // 一般向けの画面は、この値が true の店舗でだけネット予約を表示する
    expect(await read('profile')).toMatchObject({ isManagedByStore: true });
    await setVisible(true);
    expect(await counts()).toEqual(shown);
  });
});

describe('お知らせ', () => {
  const news = (part: object = {}) => ({
    id: randomUUID(),
    title: '年末年始の営業',
    body: '1月3日まで休業します。',
    startsMs: Date.now() - DAY_MS,
    endsMs: Date.now() + DAY_MS,
    isPublished: true,
    ...part,
  });
  const create = (store: TestStore, body: object) =>
    store.manager.call<StoreNews>('post', store.path('/news'), body);

  it('期間の中の、公開したものだけが客に見える。送り直しても 1 件のまま', async () => {
    const { store, restaurantId } = await linkedStore();
    const now = Date.now();
    const shown = news({
      showsOnBooking: false,
      translations: { en: { title: 'Holiday hours', isDraft: true } },
    });
    expect((await create(store, shown)).status).toBe(201);
    await create(store, shown);
    await create(store, news({ isPublished: false }));
    await create(
      store,
      news({ startsMs: now + DAY_MS, endsMs: now + 2 * DAY_MS }),
    );
    await create(
      store,
      news({ startsMs: now - 2 * DAY_MS, endsMs: now - DAY_MS }),
    );
    const read = (lang = '') =>
      publicGet<PublicNews[]>(`/v1/restaurants/${restaurantId}/news${lang}`);
    expect(await read()).toMatchObject([
      { id: shown.id, title: '年末年始の営業', showsOnBooking: false },
    ]);
    expect((await read('?lang=en'))[0].title).toBe('Holiday hours');
    const list = await store.manager.call<NewsList>('get', store.path('/news'));
    expect(list.data.news).toHaveLength(4);
  });

  it('日本語を変えると自動翻訳が消え、古い版からの保存は断る', async () => {
    const { store } = await linkedStore();
    const created = await create(
      store,
      news({ translations: { en: { title: 'Holiday', isDraft: true } } }),
    );
    const path = store.path(`/news/${created.data.id}`);
    const changed = await store.manager.call<StoreNews>('patch', path, {
      lockNo: created.data.lockNo,
      title: '臨時休業のお知らせ',
    });
    expect(changed.data.translations).toEqual({});
    const stale = await store.manager.call('patch', path, {
      lockNo: created.data.lockNo,
      title: '別の変更',
    });
    expect([stale.status, stale.code]).toEqual([409, 'EDITED_BY_OTHERS']);
    expect((await store.manager.call('delete', path)).status).toBe(204);
    expect((await store.manager.call('delete', path)).status).toBe(404);
  });

  it('期間の順の誤りと、ほかの店舗の画像は断る', async () => {
    const { store } = await linkedStore();
    const wrong = await create(
      store,
      news({ endsMs: Date.now() - 2 * DAY_MS }),
    );
    expect([wrong.status, wrong.code]).toEqual([400, 'VALIDATION_ERROR']);
    const image = await create(
      store,
      news({ imagePath: `test/stores/${randomUUID()}/x.webp` }),
    );
    expect(image.status).toBe(422);
  });

  it('本人確認の前は、公開にしても客に見えない', async () => {
    const { store, restaurantId } = await linkedStore(false);
    expect((await create(store, news())).status).toBe(201);
    expect(
      await publicGet<PublicNews[]>(`/v1/restaurants/${restaurantId}/news`),
    ).toEqual([]);
  });
});

describe('口コミへの返信', () => {
  let restoreSetting: () => void;
  beforeAll(() => {
    restoreSetting = publishReplies();
  });
  afterAll(() => restoreSetting());

  it('アプリの利用者の口コミと投稿だけを並べ、写真つきの口コミは 1 件にする', async () => {
    const { store, restaurantId } = await linkedStore();
    const user = await createUser('はなこ');
    const media = await createPost(restaurantId, user);
    const review = await createReview(restaurantId, user, 2, media);
    const post = await createPost(restaurantId, user);
    await createReview(restaurantId, null, 5);
    // 店舗が掲載した SNS の投稿は、お客様の投稿ではない
    expect(
      (await addVideo(store, { url: newUrl(), dishCategoryId: 'Q1' })).status,
    ).toBe(201);
    const list = async (query = '') =>
      (
        await store.manager.call<VoicePage>(
          'get',
          store.path(`/voices${query}`),
        )
      ).data.items;
    expect((await list()).map((voice) => voice.kind).toSorted()).toEqual([
      'post',
      'review',
    ]);
    expect(await list('?kind=review&maxRating=3')).toMatchObject([
      { authorName: 'はなこ', rating: 2, comment: '2点の感想', reply: null },
    ]);
    const summary = await store.manager.call<VoiceSummary>(
      'get',
      store.path('/voices/summary'),
    );
    expect(summary.data).toMatchObject({
      reviewCount: 1,
      postCount: 1,
      averageRating: 2,
    });

    // 返信はレビューのコメントに保存するため、感想の無い投稿には返信できない
    const replyTo = (path: string) =>
      store.manager.call<StoreReply>(
        'put',
        store.path(`/voices/${path}/reply`),
        {
          body: 'ありがとうございます。',
        },
      );
    expect((await replyTo(`post/${post}`)).status).toBe(404);
    expect(await list('?unanswered=true')).toMatchObject([{ id: review }]);
    expect((await replyTo(`review/${review}`)).status).toBe(200);
    expect(await list('?unanswered=true')).toEqual([]);
    expect(await list('?kind=review')).toMatchObject([
      { id: review, reply: { body: 'ありがとうございます。' } },
    ]);
    const shown = await publicGet<PublicReply[]>(
      `/v1/restaurants/${restaurantId}/replies`,
    );
    expect(shown).toMatchObject([
      {
        target: { type: 'dish_reviews', id: review },
        storeName: 'テスト食堂',
        body: 'ありがとうございます。',
      },
    ]);
  });

  it('ほかの人が先に書いた返信を、知らずに上書きしない。削除すると客からも消える', async () => {
    const { store, restaurantId } = await linkedStore();
    const review = await createReview(restaurantId, await createUser('A'), 4);
    const path = store.path(`/voices/review/${review}/reply`);
    const send = (body: object) =>
      store.manager.call<StoreReply>('put', path, body);
    const first = await send({ body: '1 回目' });
    expect((await send({ body: '同時に書いた' })).code).toBe(
      'EDITED_BY_OTHERS',
    );
    const second = await send({ body: '2 回目', lockNo: first.data.lockNo });
    expect(second.data.body).toBe('2 回目');
    expect((await store.manager.call('delete', path)).status).toBe(204);
    expect(
      await publicGet<PublicReply[]>(`/v1/restaurants/${restaurantId}/replies`),
    ).toEqual([]);
  });

  it('本人確認の前は返信できず、ほかの店の口コミには返信も通報もできない', async () => {
    const [{ store }, { store: draft, restaurantId }] = [
      await linkedStore(),
      await linkedStore(false),
    ];
    const review = await createReview(restaurantId, await createUser('A'), 4);
    expect(
      (
        await draft.manager.call(
          'put',
          draft.path(`/voices/review/${review}/reply`),
          { body: '返信' },
        )
      ).code,
    ).toBe('STORE_NOT_VERIFIED');
    for (const [method, path, body] of [
      ['put', 'reply', { body: '返信' }],
      ['post', 'flag', { reason: 'spam' }],
    ] as const)
      expect(
        (
          await store.manager.call(
            method,
            store.path(`/voices/review/${review}/${path}`),
            body,
          )
        ).status,
      ).toBe(404);
  });

  it('通報は運営に届き、口コミの表示は変わらない', async () => {
    const { store, restaurantId } = await linkedStore();
    const review = await createReview(restaurantId, await createUser('A'), 1);
    const flag = (detail = '来店の記録がありません') =>
      store.manager.call('post', store.path(`/voices/review/${review}/flag`), {
        reason: 'misinformation',
        detail,
      });
    // DB に保存できない文字
    for (const text of ['a\0', 'a\uD83D'])
      expect((await flag(text)).status).toBe(400);
    expect((await flag()).status).toBe(204);
    expect((await flag()).status).toBe(204);
    expect(
      await api.db.content_reports.findMany({ where: { target_id: review } }),
    ).toMatchObject([{ target_type: 'dish_reviews', status: 'pending' }]);
    const { data } = await store.manager.call<VoicePage>(
      'get',
      store.path('/voices'),
    );
    expect(data.items).toMatchObject([{ id: review, isFlagged: true }]);
  });
});

describe('店舗情報の修正依頼', () => {
  const reports = async (store: TestStore) =>
    (
      await store.manager.call<StoreReportList>(
        'get',
        store.path('/voices/reports'),
      )
    ).data.reports;
  const inbox = async (store: TestStore, status = 'open') =>
    (
      await store.manager.call<InboxList>(
        'get',
        store.path(`/inbox?status=${status}`),
      )
    ).data.items;

  it('本人確認の済んだ店舗に届き、回答すると、受付箱と報告が完了する', async () => {
    const { store, restaurantId } = await linkedStore();
    const { data: sent } = await report(restaurantId);
    expect(await reports(store)).toMatchObject([
      {
        id: sent.reportId,
        field: 'name',
        proposedValue: '新店名',
        currentValue: '料理の試験の店舗',
        answer: null,
      },
    ]);
    expect(await inbox(store)).toMatchObject([
      {
        id: sent.reportId,
        kind: 'correction',
        payload: { code: 'store_report', field: 'name' },
      },
    ]);
    // 受付箱の一覧に、お客様が書いた文を入れない
    expect(JSON.stringify(await inbox(store))).not.toContain('新店名');

    const answered = await store.manager.call<StoreReport>(
      'post',
      store.path(`/voices/reports/${sent.reportId}/answer`),
      { answer: 'disputed' },
    );
    expect(answered.data.answer).toBe('disputed');
    expect(await inbox(store)).toEqual([]);
    expect(await inbox(store, 'done')).toHaveLength(1);
    const row = await api.db.restaurant_reports.findUniqueOrThrow({
      where: { id: sent.reportId },
    });
    expect(row).toMatchObject({
      status: 'rejected',
      resolved_at: expect.any(Date) as Date,
    });
  });

  it('本人確認の前の店の依頼は運営が見る。確認が済むと、残っている分が店舗に渡る', async () => {
    const { store, restaurantId } = await linkedStore(false);
    await report(restaurantId, 'closed');
    expect(await reports(store)).toEqual([]);
    await api.db.stores.update({
      where: { id: store.storeId },
      data: { verification_status: 'verified', verified_at: new Date() },
    });
    expect(await reports(store)).toMatchObject([{ field: 'closed' }]);
  });

  it('店舗へ渡せなくても、お客様の報告は受け付ける', async () => {
    const { restaurantId } = await linkedStore();
    const route = jest
      .spyOn(api.get(StoreReportsService), 'route')
      .mockRejectedValue(new Error('locked'));
    expect((await report(restaurantId)).status).toBe(201);
    route.mockRestore();
  });

  it('ほかの店舗の依頼には答えられない', async () => {
    const [{ store }, { restaurantId }] = [
      await linkedStore(),
      await linkedStore(),
    ];
    const { data: sent } = await report(restaurantId);
    const reply = await store.manager.call(
      'post',
      store.path(`/voices/reports/${sent.reportId}/answer`),
      { answer: 'accepted' },
    );
    expect(reply.status).toBe(404);
  });
});
