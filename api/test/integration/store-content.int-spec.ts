import { randomUUID } from 'node:crypto';
import type { InboxList } from '@shared/contracts/inbox';
import type {
  PublicMenus,
  PublicNews,
  PublicPhotos,
  PublicReply,
  PublicVideo,
} from '@shared/contracts/menus';
import type { NewsList, StoreNews } from '@shared/contracts/storeNews';
import type {
  GuestPostPage,
  SocialAccount,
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
import { SnsOembedService } from '../../src/v1/dish-media-imports/sns-oembed.service';
import { StoreReportsService } from '../../src/v1/business/content/store-reports.service';
import { startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  createTestRestaurant,
  createTestStore,
  passSecondFactor,
  setPageVisibility,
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

async function linkedStore(isVerified = true) {
  const store = await createTestStore(api);
  const restaurantId = await createTestRestaurant(api, '発信の店');
  await api.db.stores.update({
    where: { id: store.storeId },
    data: {
      restaurant_id: restaurantId,
      ...(isVerified
        ? { verification_status: 'verified', verified_at: new Date() }
        : {}),
    },
  });
  await setPageVisibility(
    api,
    { storeId: store.storeId, restaurantId },
    isVerified,
  );
  return { store, restaurantId };
}
async function publishedMenu(store: TestStore, names: readonly string[]) {
  const menuId = randomUUID();
  await store.manager.call('post', store.path('/menus'), {
    id: menuId,
    name: 'グランドメニュー',
    kind: 'regular',
  });
  const items = names.map((name) => ({
    id: randomUUID(),
    name,
    priceAmount: 700,
    dishCategoryId: 'Q1',
  }));
  await store.manager.call('post', store.path(`/menus/${menuId}/items`), {
    items,
  });
  await store.manager.call('post', store.path(`/menus/${menuId}/publish`), {});
  return items.map((item) => item.id);
}
/** 投稿先への問い合わせの返事だけを差し替える */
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
  await api.db.$executeRaw`
    INSERT INTO dish_categories (id, label_en, labels, image_url, tags)
    VALUES ('Q1', 'Karaage', '{"ja":"唐揚げ"}', '', '{}'), ('Q2', 'Cheese', '{"ja":"チーズ"}', '', '{}')`;
  fetchMetadata = jest.spyOn(api.get(SnsOembedService), 'fetchMetadata');
});
beforeEach(() => nextPost());
afterAll(() => api.close());

describe('動画を店のページに載せる', () => {
  it('URL から取り込み、品目に関連付けると、一般向けの品と店ページに出る', async () => {
    const { store, restaurantId } = await linkedStore();
    const [karaage] = await publishedMenu(store, ['鶏もも', '枝豆']);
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
      isOfficial: false,
      playback: 'playable',
    });
    expect(await api.db.dish_media.count()).toBe(0);

    const added = await addVideo(store, { url, menuItemIds: [karaage] });
    expect(added.status).toBe(201);
    expect(added.data).toMatchObject({
      isPublished: true,
      dishName: '唐揚げ',
      menuItemIds: [karaage],
    });
    // 店舗の人の «食べたい» には入れない
    expect(await api.db.reactions.count()).toBe(0);

    const videos = await publicGet<PublicVideo[]>(
      `/v1/restaurants/${restaurantId}/videos`,
    );
    expect(videos).toEqual([
      {
        dishMediaId: added.data.id,
        isPinned: false,
        isOfficial: false,
        menuItemIds: [karaage],
      },
    ]);
    const { menus } = await publicGet<PublicMenus>(
      `/v1/restaurants/${restaurantId}/menus`,
    );
    expect(menus[0].sections[0].items.map((item) => item.videoIds)).toEqual([
      [added.data.id],
      [],
    ]);
  });

  it('同じ投稿をもう一度登録しても 1 件のまま。品目の関連付けは足される', async () => {
    const { store } = await linkedStore();
    const [first, second] = await publishedMenu(store, ['鶏もも', '枝豆']);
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

  it('非表示・再生できない投稿・削除された投稿は、店ページにも品にも出ない', async () => {
    const { store, restaurantId } = await linkedStore();
    const [item] = await publishedMenu(store, ['鶏もも']);
    const shown = await addVideo(store, { url: newUrl(), menuItemIds: [item] });
    const hidden = await addVideo(store, {
      url: newUrl(),
      menuItemIds: [item],
    });
    await store.manager.call('patch', store.path(`/videos/${hidden.data.id}`), {
      isPublished: false,
    });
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
    const { menus } = await publicGet<PublicMenus>(
      `/v1/restaurants/${restaurantId}/menus`,
    );
    expect(menus[0].sections[0].items[0].videoIds).toEqual([shown.data.id]);
  });

  it('固定した投稿が先頭に来る。外すと、品との関連付けも消える', async () => {
    const { store, restaurantId } = await linkedStore();
    const [item] = await publishedMenu(store, ['鶏もも']);
    const first = await addVideo(store, { url: newUrl(), menuItemIds: [item] });
    const second = await addVideo(store, {
      url: newUrl(),
      menuItemIds: [item],
    });
    const pinned = await store.manager.call<StoreVideo>(
      'patch',
      store.path(`/videos/${first.data.id}`),
      { isPinned: true, menuItemIds: [] },
    );
    expect(pinned.data).toMatchObject({ isPinned: true, menuItemIds: [] });
    const ids = async () =>
      (
        await publicGet<PublicVideo[]>(`/v1/restaurants/${restaurantId}/videos`)
      ).map((video) => video.dishMediaId);
    expect(await ids()).toEqual([first.data.id, second.data.id]);
    await store.manager.call('delete', store.path(`/videos/${second.data.id}`));
    expect(await ids()).toEqual([first.data.id]);
    expect(
      await api.db.restaurant_menu_item_media.count({
        where: { dish_media_id: second.data.id },
      }),
    ).toBe(0);
    expect(
      await api.db.dish_media.count({ where: { id: second.data.id } }),
    ).toBe(1);
  });

  it('料理が決まらない投稿・対応していない URL は、理由を返して断る', async () => {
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
    expect(chosen.data.dishName).toBe('チーズ');
    const other = await addVideo(store, { url: 'https://example.com/a' });
    expect([other.status, other.code]).toEqual([422, 'VIDEO_NOT_SUPPORTED']);
  });

  it('ほかの店舗の品目・動画には触れない', async () => {
    const [{ store }, { store: other }] = [
      await linkedStore(),
      await linkedStore(),
    ];
    const [item] = await publishedMenu(other, ['鶏もも']);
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
      { isPublished: false },
    );
    expect(reply.status).toBe(404);
  });
});

describe('お客様の投稿を店のページに載せる', () => {
  it('投稿者のいる投稿だけを新しい順に出し、選ぶと一覧から外れる', async () => {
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

    const added = await addVideo(store, { dishMediaId: posts[0] });
    expect(added.data).toMatchObject({ isOfficial: false, provider: null });
    expect((await list()).items).toHaveLength(2);

    const elsewhere = await createPost(
      await createTestRestaurant(api, 'ほかの店'),
      user,
    );
    expect((await addVideo(store, { dishMediaId: elsewhere })).status).toBe(
      404,
    );
  });
});

describe('店の SNS アカウント', () => {
  it('確認用コードのある本人の投稿でだけ «公式» になり、店のページのリンクに出る', async () => {
    const { store, restaurantId } = await linkedStore();
    const add = (account: string) =>
      store.manager.call<SocialAccount>(
        'post',
        store.path('/social-accounts'),
        {
          platform: 'tiktok',
          account,
        },
      );
    expect((await add('https://example.com/x')).code).toBe(
      'SOCIAL_ACCOUNT_INVALID',
    );
    const account = (await add('@Mihon_Sakaba')).data;
    expect(account).toMatchObject({
      handle: 'Mihon_Sakaba',
      isConfirmed: false,
    });
    expect((await add('https://www.tiktok.com/@mihon_sakaba')).data.id).toBe(
      account.id,
    );
    const links = () =>
      api.db.restaurant_links.count({
        where: { restaurant_id: restaurantId, kind: 'tiktok', source: 'owner' },
      });
    expect(await links()).toBe(1);

    const url = newUrl();
    expect(
      (await addVideo(store, { url, dishCategoryId: 'Q1' })).data.isOfficial,
    ).toBe(false);
    const confirm = () =>
      store.manager.call<SocialAccount>(
        'post',
        store.path(`/social-accounts/${account.id}/confirm`),
        { url: newUrl() },
      );
    expect((await confirm()).body.details).toEqual({ reason: 'no_code' });
    nextPost({
      title: `確認 ${account.confirmCode}`,
      authorUrl: 'https://www.tiktok.com/@someone_else',
    });
    expect((await confirm()).body.details).toEqual({ reason: 'other_account' });
    nextPost({ title: `確認 ${account.confirmCode}` });
    expect((await confirm()).data).toMatchObject({
      isConfirmed: true,
      confirmCode: null,
    });

    nextPost();
    expect((await addVideo(store, { url })).data.isOfficial).toBe(true);
    nextPost({ authorUrl: 'https://www.tiktok.com/@someone_else' });
    expect(
      (await addVideo(store, { url: newUrl(), dishCategoryId: 'Q1' })).data
        .isOfficial,
    ).toBe(false);

    await store.manager.call(
      'delete',
      store.path(`/social-accounts/${account.id}`),
    );
    expect(await links()).toBe(0);
  });
});

describe('店舗ページの非公開', () => {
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
    await publishedMenu(store, ['鶏もも']);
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
        menus: (await read<PublicMenus>('menus')).menus.length,
        photos: photos.photos.length + (photos.cover ? 1 : 0),
        news: (await read<PublicNews[]>('news')).length,
        videos: (await read<PublicVideo[]>('videos')).length,
        replies: (await read<PublicReply[]>('replies')).length,
      };
    };
    const shown = { menus: 1, photos: 1, news: 1, videos: 1, replies: 1 };
    expect(await counts()).toEqual(shown);
    await setVisible(false);
    expect(await counts()).toEqual({
      menus: 0,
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

describe('口コミ・投稿への返信', () => {
  it('アプリの利用者の口コミと投稿だけを並べ、写真つきの口コミは 1 件にする', async () => {
    const { store, restaurantId } = await linkedStore();
    const user = await createUser('はなこ');
    const media = await createPost(restaurantId, user);
    await createReview(restaurantId, user, 2, media);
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

    const reply = await store.manager.call<StoreReply>(
      'put',
      store.path(`/voices/post/${post}/reply`),
      { body: 'ありがとうございます。' },
    );
    expect(reply.status).toBe(200);
    expect(await list('?unanswered=true')).toHaveLength(1);
    const shown = await publicGet<PublicReply[]>(
      `/v1/restaurants/${restaurantId}/replies`,
    );
    expect(shown).toMatchObject([
      {
        target: { type: 'dish_media', id: post },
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
    const flag = () =>
      store.manager.call('post', store.path(`/voices/review/${review}/flag`), {
        reason: 'misinformation',
        detail: '来店の記録がありません',
      });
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

  it('本人確認の済んだ店舗に届き、答えると受付箱も片付く。運営の判断はまだ残る', async () => {
    const { store, restaurantId } = await linkedStore();
    const { data: sent } = await report(restaurantId);
    expect(await reports(store)).toMatchObject([
      {
        id: sent.reportId,
        field: 'name',
        proposedValue: '新店名',
        currentValue: '発信の店',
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
    expect(row.status).toBe('pending');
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
