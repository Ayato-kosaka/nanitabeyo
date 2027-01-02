import type { OpsContentStop } from '@shared/contracts/ops';
import type { StoreVideo } from '@shared/contracts/storeVideos';
import type { VerificationState } from '@shared/contracts/stores';
import { BusinessTransaction } from '../../src/core/business';
import {
  enqueueOutbox,
  OutboxDispatcher,
  OutboxRegistry,
} from '../../src/core/ledger';
import { SafeFetchService } from '../../src/core/safe-fetch/safe-fetch.service';
import { StorageService } from '../../src/core/storage/storage.service';
import { ContactGateway } from '../../src/v1/business/stores/contact-gateway';
import { DishMediaImportsService } from '../../src/v1/dish-media-imports/dish-media-imports.service';
import { SnsOembedService } from '../../src/v1/dish-media-imports/sns-oembed.service';
import { lockStoreMedia } from '../../src/v1/dish-media/store-media-writes';
import { type Caller, startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  changeDish,
  createTestCategories,
  holdResizes,
  newDish,
  openShop,
  type Shop,
} from './support/menu';
import { inOrder } from './support/race';
import { passSecondFactor } from './support/store';

/**
 * #2377 認証・再開・掲載の停止の解除で登録した SNS の投稿の、サムネイルの取得。
 * 投稿先への問い合わせ・画像の取得・保存先の 3 つだけを、試験の応答に置き換える。
 */
let api: TestApi;
let operator: Caller;
let resizes: ReturnType<typeof holdResizes>;
/** 投稿先への問い合わせの回数と、投稿ごとの応答。設定しない投稿は成功する */
const asked: string[] = [];
const answers = new Map<string, () => Promise<object>>();
/** 画像の取得の回数と、失敗させる投稿 */
const fetched: string[] = [];
const brokenImages = new Set<string>();

const playable = (id: string) => ({
  status: 'ok',
  metadata: {
    title: '店舗の投稿',
    description: null,
    authorName: '投稿者',
    authorUrl: null,
    thumbnailUrl: `https://p16.tiktokcdn.com/${id}.jpg`,
  },
  playback: { status: 'playable' },
});
beforeAll(async () => {
  api = await startTestApi();
  resizes = holdResizes(api);
  // 電話による認証を提供できる環境とする。番号は応答に入る
  Object.assign(api.get(ContactGateway), { isReady: true });
  await createTestCategories(api);
  jest
    .spyOn(api.get(SnsOembedService), 'fetchMetadata')
    .mockImplementation(async ({ externalContentId: id }) => {
      asked.push(id);
      return ((await answers.get(id)?.()) ?? playable(id)) as never;
    });
  jest
    .spyOn(api.get(SafeFetchService), 'fetchImage')
    .mockImplementation(async (url) => {
      const id = /(\d+)\.jpg$/.exec(url)![1];
      fetched.push(id);
      if (brokenImages.has(id)) throw new Error('UNREACHABLE');
      return { buffer: Buffer.from('image'), contentType: 'image/jpeg' };
    });
  jest
    .spyOn(api.get(StorageService), 'uploadFile')
    .mockImplementation(
      async ({ identifier }) =>
        ({ path: `test/imported-thumbnail/${identifier}.jpg` }) as never,
    );
  const user = createTestUser();
  await api.db.operators.create({
    data: { user_id: user.userId, role: 'admin' },
  });
  await passSecondFactor(api, user);
  operator = api.caller({ authorization: `Bearer ${user.token}` });
});
afterAll(() => api.close());
beforeEach(() => {
  for (const list of [asked, fetched]) list.length = 0;
  answers.clear();
  brokenImages.clear();
});
jest.setTimeout(60_000);

let postCount = 0;
const newPostId = () => `${7_400_000_000_000_000_000n + BigInt(++postCount)}`;
const addPost = async (
  { store }: Shop,
  id: string,
  body: object = { dishCategoryId: 'Q1' },
) => {
  const { status, data, code } = await store.manager.call<StoreVideo>(
    'post',
    store.path('/videos'),
    { url: `https://www.tiktok.com/@mihon/video/${id}`, ...body },
  );
  expect([status, code]).toEqual([201, null]);
  return data;
};
/** 登録済みの投稿。[投稿の ID, サムネイルの保存先があるか]。投稿の ID の順 */
const postsOf = async ({ restaurantId }: Shop) =>
  (
    await api.db.dish_media_external_embeddings.findMany({
      where: {
        dish_media: {
          is: { deleted_at: null, dishes: { restaurant_id: restaurantId } },
        },
      },
      orderBy: { external_content_id: 'asc' },
      select: {
        external_content_id: true,
        dish_media: { select: { thumbnail_path: true } },
      },
    })
  ).map((row) => [
    row.external_content_id,
    row.dish_media.thumbnail_path !== '',
  ]);
const settle = () => api.get(OutboxDispatcher).drain();
/** 終わっていない処理の件数 */
const unsentOf = ({ store }: Shop) =>
  api.db.outbox.count({
    where: { store_id: store.storeId, status: { not: 'sent' } },
  });
/** 条件を満たすまで待つ */
async function until(isMet: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !isMet(); i += 1)
    await new Promise((done) => setTimeout(done, 50));
  expect(isMet()).toBe(true);
}
/** 失敗した処理の、次に行う時刻を過ぎた状態にする */
const passTime = ({ store }: Shop) =>
  api.db.outbox.updateMany({
    where: { store_id: store.storeId, status: 'pending' },
    data: { next_attempt_at: new Date(0) },
  });

/** 認証の前の店舗と、電話での認証を始める操作 */
async function openApplicant() {
  const shop = await openShop(api, false);
  await api.db.$executeRaw`
    INSERT INTO restaurant_links (restaurant_id, kind, value, source, fetched_at)
    VALUES (${shop.restaurantId}::uuid, 'phone', '+81312345678', 'official_site', now() - interval '30 days')`;
  const { store } = shop;
  await passSecondFactor(api, store.owner);
  const start = async () => {
    const { data, status } = await store.owner.call<VerificationState>(
      'post',
      store.path('/verification'),
      { method: 'phone_call' },
    );
    expect(status).toBe(201);
    const { id, mockCode } = data.current!;
    return () =>
      store.owner.call('post', store.path(`/verification/${id}/code`), {
        code: mockCode,
      });
  };
  return { shop, start };
}
const isVerified = async ({ store }: Shop) =>
  (
    await api.db.stores.findUniqueOrThrow({
      where: { id: store.storeId },
      select: { verification_status: true },
    })
  ).verification_status === 'verified';

describe('認証で登録した投稿のサムネイル', () => {
  it('認証の完了の後に、登録したすべての投稿のサムネイルを 1 回ずつ取得する', async () => {
    const { shop, start } = await openApplicant();
    const ids = Array.from({ length: 7 }, newPostId);
    for (const id of ids) await addPost(shop, id);
    expect(fetched).toEqual([]);
    asked.length = 0;
    const verify = await start();
    expect((await verify()).status).toBe(200);
    await settle();
    expect(await postsOf(shop)).toEqual(ids.map((id) => [id, true]));
    expect(asked.toSorted()).toEqual(ids);
    expect(fetched.toSorted()).toEqual(ids);
    // 縮小の処理も、店舗が追加するときと同じく 1 件ずつ加える
    expect(resizes.queued.splice(0)).toHaveLength(ids.length);
    const [post] = await api.db.dish_media_external_embeddings.findMany({
      where: { external_content_id: ids[0] },
    });
    expect(post).toMatchObject({
      thumbnail_url: `https://p16.tiktokcdn.com/${ids[0]}.jpg`,
      playback_status: 'playable',
    });
  });

  it('取得に失敗しても、認証は完了し、投稿を表示する。問い合わせの途中の失敗だけを、時間をおいて再び行う', async () => {
    const { shop, start } = await openApplicant();
    const [plain, unknown, gone, image, broken] = Array.from(
      { length: 5 },
      newPostId,
    );
    for (const id of [plain, unknown, gone, image, broken])
      await addPost(shop, id);
    answers.set(unknown, async () => ({
      status: 'unknown',
      kind: 'fetch_failed',
      playback: { status: 'unknown' },
    }));
    answers.set(gone, async () => ({
      status: 'unavailable',
      playback: { status: 'unknown' },
    }));
    brokenImages.add(image);
    answers.set(broken, () => Promise.reject(new Error('DOWN')));
    const verify = await start();
    expect((await verify()).status).toBe(200);
    expect(await isVerified(shop)).toBe(true);
    await settle();
    const expected = (hasBroken: boolean) => [
      [plain, true],
      [unknown, false],
      [gone, false],
      [image, false],
      [broken, hasBroken],
    ];
    expect(await postsOf(shop)).toEqual(expected(false));

    answers.delete(broken);
    fetched.length = 0;
    await passTime(shop);
    await settle();
    expect(await postsOf(shop)).toEqual(expected(true));
    // 保存した投稿は、再び取得しない
    expect(fetched).not.toContain(plain);
    expect(await unsentOf(shop)).toBe(0);
  });

  it('保存の失敗が続いても、取得の処理の件数は増えない。解消すると、すべての投稿のサムネイルを取得する', async () => {
    const { shop, start } = await openApplicant();
    const ids = Array.from({ length: 23 }, newPostId);
    for (const id of ids) await addPost(shop, id);
    const broken = jest
      .spyOn(api.get(DishMediaImportsService), 'writeDetails')
      .mockRejectedValue(new Error('DB_DOWN'));
    const verify = await start();
    try {
      expect((await verify()).status).toBe(200);
      await settle();
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        // 23 件を 5 件ずつに分けた件数
        expect([attempt, await unsentOf(shop)]).toEqual([attempt, 5]);
        await passTime(shop);
        await settle();
      }
    } finally {
      broken.mockRestore();
    }
    expect(await postsOf(shop)).toEqual(ids.map((id) => [id, false]));
    await passTime(shop);
    await settle();
    expect(await postsOf(shop)).toEqual(ids.map((id) => [id, true]));
    expect(await unsentOf(shop)).toBe(0);
  });

  it('投稿先の応答を待つ間も、ほかの送信を行う', async () => {
    const { shop, start } = await openApplicant();
    const id = newPostId();
    await addPost(shop, id);
    let answer = () => {};
    const waiting = new Promise<void>((done) => (answer = done));
    answers.set(id, () => waiting.then(() => playable(id)));
    const verify = await start();
    expect((await verify()).status).toBe(200);
    try {
      await until(() => asked.filter((each) => each === id).length === 2);
      const notified = new Promise<string>((done) =>
        api.get(OutboxRegistry).handle('test.notice', async () => done('送信')),
      );
      await api
        .get(BusinessTransaction)
        .run((tx) =>
          enqueueOutbox(tx, shop.store.storeId, [
            { topic: 'test.notice', payload: {} },
          ]),
        );
      api.get(OutboxDispatcher).kick();
      const timeout = new Promise((done) =>
        setTimeout(() => done('待っている'), 3_000).unref(),
      );
      expect(await Promise.race([notified, timeout])).toBe('送信');
      expect(await postsOf(shop)).toEqual([[id, false]]);
    } finally {
      answer();
    }
    await settle();
    expect(await postsOf(shop)).toEqual([[id, true]]);
  });

  it('投稿先の応答が遅くても、認証の応答を待たせない', async () => {
    const { shop, start } = await openApplicant();
    const id = newPostId();
    await addPost(shop, id);
    let answer = () => {};
    const waiting = new Promise<void>((done) => (answer = done));
    answers.set(id, () => waiting.then(() => playable(id)));
    const verify = await start();
    expect((await verify()).status).toBe(200);
    expect(await isVerified(shop)).toBe(true);
    expect(await postsOf(shop)).toEqual([[id, false]]);
    answer();
    await settle();
    expect(await postsOf(shop)).toEqual([[id, true]]);
  });

  it('認証の二重の送信でも、認証は 1 回だけ完了し、投稿もサムネイルも重複しない', async () => {
    const { shop, start } = await openApplicant();
    const ids = [newPostId(), newPostId()];
    for (const id of ids) await addPost(shop, id);
    const verify = await start();
    const replies = await Promise.all([verify(), verify(), verify()]);
    expect(replies.filter(({ status }) => status === 200)).toHaveLength(1);
    expect(replies.filter(({ status }) => status >= 500)).toEqual([]);
    await settle();
    expect(await postsOf(shop)).toEqual(ids.map((id) => [id, true]));
    expect(fetched.toSorted()).toEqual(ids);
    // 同じ処理が 2 回行われても、取得し直さない
    await api.db.outbox.updateMany({
      where: { store_id: shop.store.storeId },
      data: { status: 'pending', next_attempt_at: new Date(0) },
    });
    expect(await settle()).toBeGreaterThan(0);
    expect(fetched).toHaveLength(ids.length);
    expect(
      await api.db.audit_logs.count({
        where: { store_id: shop.store.storeId, action: 'store.verified' },
      }),
    ).toBe(1);
  });

  it('認証の完了の後、取得の前に店舗が外した投稿は、取得しない', async () => {
    const { shop, start } = await openApplicant();
    const id = newPostId();
    await addPost(shop, id);
    const verify = await start();
    jest.spyOn(api.get(OutboxDispatcher), 'kick').mockImplementation();
    try {
      expect((await verify()).status).toBe(200);
      const media = await api.db.dish_media.findFirstOrThrow({
        where: { added_by_store_id: shop.store.storeId },
      });
      const { manager, path } = shop.store;
      const removed = await manager.call('delete', path(`/videos/${media.id}`));
      expect(removed.status).toBe(204);
    } finally {
      jest.mocked(api.get(OutboxDispatcher).kick).mockRestore();
    }
    asked.length = 0;
    await settle();
    expect(asked).toEqual([]);
    expect(await postsOf(shop)).toEqual([]);
  });
});

describe('再開・停止の解除・料理の変更で登録した投稿のサムネイル', () => {
  const restoreOf = ({ store }: Shop) =>
    store.owner.call(
      'post',
      `/v1/business/me/closed-organizations/${store.organizationId}/restore`,
    );
  const close = async ({ store }: Shop) => {
    await passSecondFactor(api, store.owner);
    const reply = await store.owner.call(
      'post',
      `/v1/business/organizations/${store.organizationId}/close`,
      { confirmName: 'テスト', reason: 'other', reasonNote: null },
    );
    expect([reply.status, reply.code]).toEqual([204, null]);
  };

  it('再開で登録した投稿のうち、サムネイルが無いものだけを取得する。取得できなくても再開は完了する', async () => {
    const shop = await openShop(api);
    const [stored, missing, broken] = [newPostId(), newPostId(), newPostId()];
    for (const id of [missing, broken]) brokenImages.add(id);
    for (const id of [stored, missing, broken]) await addPost(shop, id);
    expect(await postsOf(shop)).toEqual([
      [stored, true],
      [missing, false],
      [broken, false],
    ]);
    await close(shop);
    expect(await postsOf(shop)).toEqual([]);
    brokenImages.delete(missing);
    answers.set(broken, () => Promise.reject(new Error('DOWN')));
    fetched.length = 0;
    expect((await restoreOf(shop)).status).toBe(204);
    await settle();
    expect(await postsOf(shop)).toEqual([
      [stored, true],
      [missing, true],
      [broken, false],
    ]);
    expect(fetched).toEqual([missing]);
  });

  it('停止の解除と、料理の種類の設定で登録した投稿も取得する', async () => {
    const { shop, start } = await openApplicant();
    const [stopped, uncategorized] = [newPostId(), newPostId()];
    const dish = await newDish(shop.store, { name: '鶏' });
    await addPost(shop, stopped);
    await addPost(shop, uncategorized, { menuItemIds: [dish.id] });
    const unset = { isPublished: false, dishCategoryId: null };
    expect((await changeDish(shop.store, dish.id, unset)).status).toBe(200);
    await api.db.restaurant_media_stops.create({
      data: {
        restaurant_id: shop.restaurantId,
        provider: 'tiktok',
        external_content_id: stopped,
      },
    });
    const verify = await start();
    expect((await verify()).status).toBe(200);
    await settle();
    expect(await postsOf(shop)).toEqual([]);

    const { data } = await operator<{ items: OpsContentStop[] }>(
      'get',
      '/v1/admin/content-stops',
    );
    const [stop] = data.items;
    expect(
      (await operator('delete', `/v1/admin/content-stops/${stop.id}`)).status,
    ).toBe(204);
    await settle();
    expect(await postsOf(shop)).toEqual([[stopped, true]]);
    const set = { dishCategoryId: 'Q1', isPublished: true };
    expect((await changeDish(shop.store, dish.id, set)).status).toBe(200);
    await settle();
    expect(await postsOf(shop)).toEqual([
      [stopped, true],
      [uncategorized, true],
    ]);
  });

  it('再開の二重の送信でも、再開は 1 回だけ完了し、サムネイルを重複して取得しない', async () => {
    const shop = await openShop(api);
    const id = newPostId();
    brokenImages.add(id);
    await addPost(shop, id);
    await close(shop);
    brokenImages.clear();
    fetched.length = 0;
    const replies = await inOrder(
      api,
      (tx) => lockStoreMedia(tx, shop.store.storeId),
      [() => restoreOf(shop), () => restoreOf(shop)],
    );
    expect(replies.map(({ status }) => status).toSorted()).toEqual([204, 404]);
    await settle();
    expect(await postsOf(shop)).toEqual([[id, true]]);
    expect(fetched).toEqual([id]);
  });
});
