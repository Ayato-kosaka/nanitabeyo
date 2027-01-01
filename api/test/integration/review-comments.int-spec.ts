import { randomUUID } from 'node:crypto';
import { ModuleRef } from '@nestjs/core';
import type { AlertList } from '@shared/contracts/alerts';
import type { PublicReply } from '@shared/contracts/menus';
import type { OpsContentReport } from '@shared/contracts/ops';
import type {
  StoreReply,
  VoiceComment,
  VoiceCommentPage,
  VoicePage,
} from '@shared/contracts/voices';
import { COMMENT_NOTICE } from '@shared/domain/reviewComment';
import type {
  DishReviewComment,
  NotificationItem,
  QueryDishReviewCommentsResponse,
  QueryMeBlockedUsersResponse,
  QueryMeContentReportsResponse,
  QueryMeNotificationPreferencesResponse,
} from '@shared/v1/res';
import { CloudTasksService } from '../../src/core/cloud-tasks/cloud-tasks.service';
import { OutboxDispatcher } from '../../src/core/ledger';
import { lockStoreMedia } from '../../src/v1/dish-media/store-media-writes';
import { AppLoggerService } from '../../src/core/logger/logger.service';
import { RemoteConfigService } from '../../src/core/remote-config/remote-config.service';
import { NotificationJobService } from '../../src/internal/notifications/notification-job.service';
import { NotificationsService } from '../../src/v1/notifications/notifications.service';
import { type Caller, startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  createPost,
  createTestCategories,
  openShop,
  type Shop,
  visitorOf,
} from './support/menu';
import { inOrder } from './support/race';
import {
  createTestStore,
  nameTestUser,
  passSecondFactor,
  setPageVisibility,
} from './support/store';

let api: TestApi;
let isPublic: jest.SpyInstance;
let push: jest.SpyInstance;
beforeAll(async () => {
  api = await startTestApi();
  await createTestCategories(api);
});
afterAll(() => api?.close());
beforeEach(() => {
  isPublic = jest
    .spyOn(api.get(RemoteConfigService), 'areReviewCommentsPublic')
    .mockResolvedValue(true);
  push = jest
    .spyOn(NotificationsService.prototype, 'sendPushNotification')
    .mockResolvedValue();
  // 通知の依頼は外部のサービスを通る。届いたものとして、その場で処理する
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

type Person = { userId: string; name: string; call: Caller };
let people = 0;
async function createPerson(): Promise<Person> {
  const user = createTestUser();
  people += 1;
  const name = `利用者${people}`;
  await api.db.users.create({
    data: {
      id: user.userId,
      display_name: name,
      username: `u${user.userId.slice(0, 8)}`,
      preferred_locale: 'ja-JP',
    },
  });
  return {
    userId: user.userId,
    name,
    call: api.caller({ authorization: `Bearer ${user.token}` }),
  };
}
const leave = ({ userId }: Person) =>
  api.db.users.update({
    where: { id: userId },
    data: { deleted_at: new Date() },
  });
const block = (by: Person, target: Person) =>
  api.db.reactions.create({
    data: {
      user_id: by.userId,
      target_type: 'users',
      target_id: target.userId,
      action_type: 'block',
      created_at: new Date(),
      created_version: 'test',
      lock_no: 0,
    },
  });

/** 店舗と、写真の付いたレビュー 1 件 */
async function reviewed(shop?: Shop) {
  const { store, restaurantId } = shop ?? (await openShop(api));
  const author = await createPerson();
  const mediaId = await createPost(api, restaurantId, {
    userId: author.userId,
  });
  const { dish_id } = await api.db.dish_media.findUniqueOrThrow({
    where: { id: mediaId },
  });
  const { id: reviewId } = await api.db.dish_reviews.create({
    data: {
      dish_id,
      comment: 'おいしい',
      original_language_code: 'ja',
      user_id: author.userId,
      rating: 5,
      created_dish_media_id: mediaId,
    },
  });
  return { store, restaurantId, author, mediaId, reviewId };
}
const listComments = async (call: Caller, reviewId: string, cursor = '') =>
  (
    await call<QueryDishReviewCommentsResponse>(
      'get',
      `/v1/dish-reviews/${reviewId}/comments${cursor && `?cursor=${cursor}`}`,
    )
  ).body.data as QueryDishReviewCommentsResponse;
const bodiesFor = async (call: Caller, reviewId: string) =>
  (await listComments(call, reviewId)).data.map(({ body }) => body);
const comment = (
  { call }: Pick<Person, 'call'>,
  reviewId: string,
  body: string,
  input: object = {},
) =>
  call<DishReviewComment>('post', `/v1/dish-reviews/${reviewId}/comments`, {
    id: randomUUID(),
    body,
    ...input,
  });
const removeComment = ({ call }: Person, reviewId: string, id: string) =>
  call('delete', `/v1/dish-reviews/${reviewId}/comments/${id}`);
const reply = (
  { store }: Pick<Shop, 'store'>,
  reviewId: string,
  body: string,
  input: object = {},
) =>
  store.manager.call<StoreReply>(
    'put',
    store.path(`/voices/review/${reviewId}/reply`),
    { body, ...input },
  );
const replyTo = (
  { store }: Pick<Shop, 'store'>,
  commentId: string,
  body: string,
  input: object = {},
) =>
  store.manager.call<VoiceComment>(
    'post',
    store.path(`/voices/comment/${commentId}/replies`),
    { id: randomUUID(), body, ...input },
  );
const repliesOf = async (restaurantId: string) =>
  (
    await visitorOf(api)<PublicReply[]>(
      'get',
      `/v1/restaurants/${restaurantId}/replies`,
    )
  ).data;
const rowsOf = (reviewId: string) =>
  api.db.dish_review_comments.findMany({
    where: { dish_review_id: reviewId },
    orderBy: { created_at: 'asc' },
  });

/** 店舗の返信の通知は、確定した後に、別の処理が送る */
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++)
    if ((await api.get(OutboxDispatcher).drain()) === 0) break;
  expect(
    await api.db.outbox.count({
      where: { topic: 'review.store_comment', last_error: { not: null } },
    }),
  ).toBe(0);
}
const noticesOf = async ({ call }: Person) => {
  await settle();
  const { body } = await call('get', '/v1/notifications');
  return (body.data as { data: NotificationItem[] }).data;
};
const kindsOf = async (person: Person) =>
  (await noticesOf(person)).map(({ notification }) => notification.action_type);

describe('利用者のコメント', () => {
  it('古い順に返し、返信先と、自分のコメントであることを示す。匿名の利用者は、読めるが書けない', async () => {
    const { reviewId, author } = await reviewed();
    const guest = await createPerson();
    const first = await comment(guest, reviewId, '次に行きます');
    expect(first.status).toBe(201);
    const second = await comment(author, reviewId, 'ぜひ', {
      parentCommentId: first.data.id,
    });
    expect(second.data).toMatchObject({
      author: { id: author.userId, display_name: author.name },
      store: null,
      replyTo: { id: first.data.id, isAvailable: true },
      isMine: true,
    });
    const visitor = visitorOf(api);
    const { data, nextCursor } = await listComments(visitor, reviewId);
    expect(nextCursor).toBeNull();
    expect(data).toMatchObject([
      { id: first.data.id, body: '次に行きます', replyTo: null, isMine: false },
      { id: second.data.id, isMine: false },
    ]);
    expect((await comment({ call: visitor }, reviewId, '匿名')).status).toBe(
      403,
    );
  });

  it('先頭の字下げと改行を保存する。空白だけの本文と、1,000 文字を超える本文は断る (番号 343〜346・366〜369)', async () => {
    const shop = await reviewed();
    const { reviewId } = shop;
    const guest = await createPerson();
    const body = '\u3000字下げ\n\n 2 行目\u200B';
    expect((await comment(guest, reviewId, body)).data.body).toBe(body);
    expect((await comment(guest, reviewId, '😀'.repeat(1000))).status).toBe(
      201,
    );
    const store = await reply(shop, reviewId, body);
    expect(store.data.body).toBe(body);
    for (const blank of [
      '',
      ' \n\t',
      '\u3000',
      '\u00A0\u200B',
      '😀'.repeat(1001),
      'a\0',
      'a\uD83D',
    ]) {
      expect((await comment(guest, reviewId, blank)).status).toBe(400);
      const input = { lockNo: store.data.lockNo };
      expect((await reply(shop, reviewId, blank, input)).status).toBe(400);
    }
    expect(await rowsOf(reviewId)).toHaveLength(3);
  });

  it('同じ ID の送信し直しは 1 件のままとし、違う内容・違う人の同じ ID は断る', async () => {
    const { reviewId } = await reviewed();
    const [guest, other] = [await createPerson(), await createPerson()];
    const id = randomUUID();
    const results = await Promise.all([
      comment(guest, reviewId, '同じ', { id }),
      comment(guest, reviewId, '同じ', { id }),
    ]);
    expect(results.map(({ status }) => status)).toEqual([201, 201]);
    expect((await comment(guest, reviewId, '違う', { id })).status).toBe(409);
    expect((await comment(other, reviewId, '同じ', { id })).status).toBe(409);
    expect(await rowsOf(reviewId)).toHaveLength(1);
  });

  it('登録したコメントを本人に表示できない場合は、断って、保存しない。自分をブロックした記録は、自分のコメントに影響しない', async () => {
    const { reviewId } = await reviewed();
    const [gone, self] = [await createPerson(), await createPerson()];
    await leave(gone);
    expect((await comment(gone, reviewId, '退会の後')).status).toBe(404);
    expect(await rowsOf(reviewId)).toEqual([]);
    await block(self, self);
    expect((await comment(self, reviewId, 'コメント')).status).toBe(201);
    expect(await bodiesFor(self.call, reviewId)).toEqual(['コメント']);
  });

  it('自分のコメントだけを削除できる。残った返信には、返信先が無いことを示す', async () => {
    const { reviewId, author } = await reviewed();
    const guest = await createPerson();
    const { data: first } = await comment(guest, reviewId, '質問');
    const { data: answer } = await comment(author, reviewId, '答え', {
      parentCommentId: first.id,
    });
    expect((await removeComment(author, reviewId, first.id)).status).toBe(403);
    for (let i = 0; i < 2; i++)
      expect((await removeComment(guest, reviewId, first.id)).status).toBe(200);
    expect((await removeComment(guest, randomUUID(), first.id)).status).toBe(
      404,
    );
    const { data } = await listComments(guest.call, reviewId);
    expect(data).toMatchObject([
      { id: answer.id, replyTo: { id: first.id, isAvailable: false } },
    ]);
    const late = await comment(author, reviewId, '遅い返信', {
      parentCommentId: first.id,
    });
    expect(late.status).toBe(404);
  });

  it('削除されたレビューと、別のレビューのコメントには、コメントできない', async () => {
    const [one, another] = [await reviewed(), await reviewed()];
    const guest = await createPerson();
    const { data } = await comment(guest, one.reviewId, '別のレビュー');
    const crossed = await comment(guest, another.reviewId, '返信', {
      parentCommentId: data.id,
    });
    expect(crossed.status).toBe(404);
    await api.db.dish_reviews.update({
      where: { id: one.reviewId },
      data: { deleted_at: new Date() },
    });
    expect((await comment(guest, one.reviewId, '遅い')).status).toBe(404);
    expect(
      (await guest.call('get', `/v1/dish-reviews/${one.reviewId}/comments`))
        .status,
    ).toBe(404);
  });

  it('同じ時刻のコメントも、続きの取得で抜けない', async () => {
    const { reviewId } = await reviewed();
    const guest = await createPerson();
    const at = Date.now() - 60_000;
    await api.db.$executeRaw`
      INSERT INTO dish_review_comments (dish_review_id, user_id, written_by, body, created_at)
      SELECT ${reviewId}::uuid, ${guest.userId}::uuid, ${guest.userId}::uuid, n::text,
        ${new Date(at)}::timestamptz + make_interval(secs => (n / 40) * 0.001 + n * 0.0000001)
      FROM generate_series(1, 65) n`;
    const seen: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const page: QueryDishReviewCommentsResponse = await listComments(
        guest.call,
        reviewId,
        cursor,
      );
      seen.push(...page.data.map(({ body }) => body));
      cursor = page.nextCursor;
    }
    expect(seen.map(Number).toSorted((a, b) => a - b)).toEqual(
      Array.from({ length: 65 }, (_, index) => index + 1),
    );
  });

  it('1 分間に登録できる件数に、利用者ごとの上限がある', async () => {
    const { reviewId } = await reviewed();
    const [guest, other] = [await createPerson(), await createPerson()];
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++)
      statuses.push((await comment(guest, reviewId, `${i}`)).status);
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(201));
    expect(statuses[10]).toBe(429);
    expect((await comment(other, reviewId, '別の人')).status).toBe(201);
  });

  it('本文を、ログに書かない', async () => {
    const shop = await reviewed();
    const guest = await createPerson();
    const logs = (['log', 'warn', 'error', 'debug'] as const).map((level) =>
      jest.spyOn(api.get(AppLoggerService), level),
    );
    // SQL の引数の記録（本番以外）
    const queries = jest.spyOn(console, 'log').mockImplementation();
    const secret = '本文の目印';
    const { data } = await comment(guest, shop.reviewId, secret);
    await replyTo(shop, data.id, secret);
    await settle();
    await guest.call('post', '/v1/content-reports/', {
      targetType: 'dish_review_comments',
      targetId: data.id,
      reasonCode: 'other',
      reasonText: secret,
    });
    const report = {
      restaurantId: shop.restaurantId,
      field: 'name',
      proposedValue: secret,
    };
    for (const path of ['/v1/restaurant-reports', '/V1/Restaurant-Reports/'])
      await guest.call('post', path, report);
    const reports = await api.db.restaurant_reports.findMany({
      where: { restaurant_id: shop.restaurantId },
    });
    expect(reports).toMatchObject([{ proposed_value: secret }]);
    expect(queries.mock.calls.some(([line]) => /INSERT/.test(line))).toBe(true);
    expect(logs.some((log) => log.mock.calls.length > 0)).toBe(true);
    for (const log of [...logs, queries])
      expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
  });
});

describe('店舗の返信', () => {
  it('口コミへの返信は 1 件。コメントへの返信は、件数を制限しない。写真・動画の投稿には返信できない (番号 8・24)', async () => {
    const shop = await reviewed();
    const { store, reviewId, restaurantId } = shop;
    const guest = await createPerson();
    const { data: asked } = await comment(guest, reviewId, '予約できますか');
    const { data: first } = await reply(shop, reviewId, '1 回目');
    expect((await reply(shop, reviewId, '同時')).code).toBe('EDITED_BY_OTHERS');
    const { data: second } = await reply(shop, reviewId, '2 回目', {
      lockNo: first.lockNo,
    });
    expect(second).toMatchObject({ body: '2 回目', isPublished: true });
    for (const body of ['できます', 'お電話でも承ります'])
      expect((await replyTo(shop, asked.id, body)).status).toBe(201);

    const { data } = await listComments(guest.call, reviewId);
    expect(data).toMatchObject([
      { body: '予約できますか', store: null },
      {
        body: '2 回目',
        author: null,
        store: { name: 'テスト食堂' },
        replyTo: null,
      },
      { body: 'できます', replyTo: { id: asked.id, isAvailable: true } },
      { body: 'お電話でも承ります', store: { name: 'テスト食堂' } },
    ]);
    // 店舗ページには、口コミへの返信だけを返す
    expect(await repliesOf(restaurantId)).toMatchObject([
      { target: { type: 'dish_reviews', id: reviewId }, body: '2 回目' },
    ]);
    const post = await createPost(api, restaurantId, { userId: guest.userId });
    const toPost = await store.manager.call(
      'put',
      store.path(`/voices/post/${post}/reply`),
      { body: '投稿への返信' },
    );
    expect(toPost.status).toBe(404);
  });

  it('未返信の絞り込みは、返信の無い口コミだけを返す。削除した返信は、もう一度書ける', async () => {
    const shop = await reviewed();
    const { store, reviewId } = shop;
    const unanswered = async () =>
      (
        await store.manager.call<VoicePage>(
          'get',
          store.path('/voices?unanswered=true'),
        )
      ).data.items.map(({ id }) => id);
    await createPost(api, shop.restaurantId, {
      userId: (await createPerson()).userId,
    });
    expect(await unanswered()).toEqual([reviewId]);
    await reply(shop, reviewId, '返信');
    expect(await unanswered()).toEqual([]);
    const remove = () =>
      store.manager.call(
        'delete',
        store.path(`/voices/review/${reviewId}/reply`),
      );
    expect((await remove()).status).toBe(204);
    expect((await remove()).status).toBe(404);
    expect(await unanswered()).toEqual([reviewId]);
    expect((await reply(shop, reviewId, '書き直し')).status).toBe(200);
    expect(await bodiesFor(visitorOf(api), reviewId)).toEqual(['書き直し']);
  });

  it('店舗の画面には、利用者のコメントと自分の返信を返す。削除できるのは、自分の返信だけ', async () => {
    const shop = await reviewed();
    const { store, reviewId } = shop;
    const guest = await createPerson();
    const { data: asked } = await comment(guest, reviewId, '質問');
    const { data: answer } = await replyTo(shop, asked.id, '回答');
    const path = store.path(`/voices/review/${reviewId}/comments`);
    const list = async () =>
      (await store.manager.call<VoiceCommentPage>('get', path)).data.items;
    expect(await list()).toMatchObject([
      {
        id: asked.id,
        isStore: false,
        authorName: guest.name,
        isFlagged: false,
      },
      { id: answer.id, isStore: true, authorName: null, replyToId: asked.id },
    ]);
    const act = (id: string) =>
      store.manager.call('delete', store.path(`/voices/comment/${id}`));
    expect((await act(asked.id)).status).toBe(404);
    expect((await act(answer.id)).status).toBe(204);
    expect(await list()).toHaveLength(1);
    // 自分の返信に、店舗から返信することはできない
    expect((await replyTo(shop, answer.id, '続き')).status).toBe(404);
  });

  it('ほかの店舗の口コミのコメントには、返信・通報・閲覧のどれもできない', async () => {
    const [shop, other] = [await reviewed(), await openShop(api)];
    const guest = await createPerson();
    const { data } = await comment(guest, shop.reviewId, '質問');
    expect((await replyTo(other, data.id, '回答')).status).toBe(404);
    const { store } = other;
    const flagged = await store.manager.call(
      'post',
      store.path(`/voices/comment/${data.id}/flag`),
      { reason: 'spam' },
    );
    expect(flagged.status).toBe(404);
    const listed = await store.manager.call(
      'get',
      store.path(`/voices/review/${shop.reviewId}/comments`),
    );
    expect(listed.status).toBe(404);
  });

  it('運営者が替わると、前の運営者の返信を、一覧・店舗ページ・新しい運営者の画面に出さない (番号 9)', async () => {
    const before = await reviewed();
    const { reviewId, restaurantId } = before;
    const guest = await createPerson();
    const { data: asked } = await comment(guest, reviewId, '質問');
    await reply(before, reviewId, '前の運営者');
    const { data: answer } = await replyTo(before, asked.id, '前の回答');
    await comment(guest, reviewId, 'ありがとう', {
      parentCommentId: answer.id,
    });

    const store = await createTestStore(api);
    await api.db.stores.update({
      where: { id: before.store.storeId },
      data: { verification_status: 'unverified' },
    });
    await api.db.stores.update({
      where: { id: store.storeId },
      data: {
        restaurant_id: restaurantId,
        verification_status: 'verified',
        verified_at: new Date(),
      },
    });
    await setPageVisibility(
      api,
      { storeId: before.store.storeId, restaurantId },
      false,
    );
    await setPageVisibility(
      api,
      { storeId: store.storeId, restaurantId },
      true,
    );

    const { data } = await listComments(guest.call, reviewId);
    expect(data).toMatchObject([
      { body: '質問' },
      { body: 'ありがとう', replyTo: { id: answer.id, isAvailable: false } },
    ]);
    expect(await repliesOf(restaurantId)).toEqual([]);
    const voices = await store.manager.call<VoicePage>(
      'get',
      store.path('/voices?kind=review'),
    );
    expect(voices.data.items).toMatchObject([{ id: reviewId, reply: null }]);
    expect((await reply({ store }, reviewId, '新しい運営者')).status).toBe(200);
    expect(await repliesOf(restaurantId)).toMatchObject([
      { body: '新しい運営者' },
    ]);
    expect((await reply(before, reviewId, '前の運営者')).code).toBe(
      'STORE_NOT_VERIFIED',
    );
  });

  it('2 人が同時に口コミへ返信しても 1 件だけになり、後の人には、ほかの人が書いたことを返す (番号 8)', async () => {
    const shop = await reviewed();
    const results = await inOrder(
      api,
      (tx) => lockStoreMedia(tx, shop.store.storeId),
      [
        () => reply(shop, shop.reviewId, '先'),
        () => reply(shop, shop.reviewId, '後'),
      ],
    );
    expect(results.map(({ status, code }) => [status, code])).toEqual([
      [200, null],
      [409, 'EDITED_BY_OTHERS'],
    ]);
    expect(await rowsOf(shop.reviewId)).toMatchObject([{ body: '先' }]);
  });

  it('同じ人が同じ返信を送信し直すと、保存済みの返信を返す。版を進めず、もう一度知らせない (番号 8)', async () => {
    const shop = await reviewed();
    const { reviewId, author, store } = shop;
    const [first, second] = await inOrder(
      api,
      (tx) => lockStoreMedia(tx, store.storeId),
      [
        () => reply(shop, reviewId, '返信'),
        () => reply(shop, reviewId, '返信'),
      ],
    );
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.data).toEqual(first.data);
    const input = { lockNo: first.data.lockNo };
    const edited = await reply(shop, reviewId, '修正', input);
    expect((await reply(shop, reviewId, '修正', input)).data).toEqual(
      edited.data,
    );
    // ほかの人が書いた返信は、本文が同じでも、ほかの人が書いたことを返す
    const others = await store.owner.call<StoreReply>(
      'put',
      store.path(`/voices/review/${reviewId}/reply`),
      { body: '修正' },
    );
    expect(others.code).toBe('EDITED_BY_OTHERS');
    expect(await kindsOf(author)).toEqual(['store_reply']);
  });

  it('レビューの投稿者が退会すると、レビューへの返信も、店舗ページに返さない', async () => {
    const shop = await reviewed();
    const { reviewId, author, restaurantId } = shop;
    const guest = await createPerson();
    const { data: asked } = await comment(guest, reviewId, '質問');
    await reply(shop, reviewId, '返信');
    await settle();
    expect(await repliesOf(restaurantId)).toHaveLength(1);
    await leave(author);
    expect(await repliesOf(restaurantId)).toEqual([]);
    expect((await replyTo(shop, asked.id, '回答')).status).toBe(404);
  });

  it('返信の修正と削除が重なると、後の修正は断り、削除した返信を戻さない (番号 8)', async () => {
    const shop = await reviewed();
    const { store, reviewId } = shop;
    const { data } = await reply(shop, reviewId, '返信');
    const results = await inOrder<{ status: number }>(
      api,
      (tx) => lockStoreMedia(tx, store.storeId),
      [
        () =>
          store.manager.call(
            'delete',
            store.path(`/voices/review/${reviewId}/reply`),
          ),
        () => reply(shop, reviewId, '修正', { lockNo: data.lockNo }),
      ],
    );
    expect(results.map(({ status }) => status)).toEqual([204, 409]);
    expect(await bodiesFor(visitorOf(api), reviewId)).toEqual([]);
  });
});

describe('公開の切り替え', () => {
  it('公開の前は、コメントと返信を返さず、コメントを受け付けず、通知しない。店舗の返信は保存し、公開すると表示する', async () => {
    const shop = await reviewed();
    const { reviewId, author, restaurantId } = shop;
    const guest = await createPerson();
    const categoriesOf = async () =>
      (
        (await guest.call('get', '/v1/users/me/notification-preferences')).body
          .data as QueryMeNotificationPreferencesResponse
      ).data.map(({ category }) => category);
    expect(await categoriesOf()).toContain('comments');

    isPublic.mockResolvedValue(false);
    expect(await categoriesOf()).not.toContain('comments');
    const saved = await reply(shop, reviewId, '返信');
    expect(saved.data).toMatchObject({ body: '返信', isPublished: false });
    expect((await comment(guest, reviewId, 'コメント')).status).toBe(404);
    expect(await listComments(guest.call, reviewId)).toEqual({
      data: [],
      nextCursor: null,
    });
    expect(await repliesOf(restaurantId)).toEqual([]);
    expect(await kindsOf(author)).toEqual([]);

    isPublic.mockResolvedValue(true);
    expect(await bodiesFor(guest.call, reviewId)).toEqual(['返信']);
    expect(await repliesOf(restaurantId)).toHaveLength(1);
  });

  it('設定の既定は、公開しない', async () => {
    isPublic.mockRestore();
    const config = api.get(RemoteConfigService);
    jest.spyOn(config, 'getRemoteConfigValue').mockResolvedValue('false');
    expect(await config.areReviewCommentsPublic()).toBe(false);
  });
});

describe('通知', () => {
  it('レビューの投稿者と返信の相手に知らせる。両方に当たる人には 1 件だけ、自分の操作は知らせない。プッシュ通知に、開くコメントを付ける (番号 8)', async () => {
    const shop = await reviewed();
    const { reviewId, author, mediaId } = shop;
    const guest = await createPerson();
    const { data: asked } = await comment(guest, reviewId, '質問');
    await comment(guest, reviewId, '続き', { parentCommentId: asked.id });
    const { data: answer } = await comment(author, reviewId, '回答', {
      parentCommentId: asked.id,
    });
    await comment(guest, reviewId, 'お礼', { parentCommentId: answer.id });
    await reply(shop, reviewId, '店舗から');
    await replyTo(shop, asked.id, '店舗の回答');

    expect(await kindsOf(guest)).toEqual(['reply', 'reply']);
    const notices = await noticesOf(author);
    expect(
      notices.map(({ notification, actors, reviewComment }) => [
        notification.action_type,
        actors[0]?.id ?? reviewComment?.storeName,
      ]),
    ).toEqual([
      ['comment', 'テスト食堂'],
      ['store_reply', 'テスト食堂'],
      ['reply', guest.userId],
      ['comment', guest.userId],
      ['comment', guest.userId],
    ]);
    for (const { reviewComment, dishMediaEntries } of notices) {
      expect(reviewComment?.dishReviewId).toBe(reviewId);
      expect(dishMediaEntries?.dish_media.id).toBe(mediaId);
    }
    expect(push.mock.calls).toContainEqual([
      author.userId,
      {
        title: 'テスト食堂',
        body: 'あなたのレビューに返信しました',
        data: {
          type: COMMENT_NOTICE,
          commentId: notices[1].notification.target_id,
        },
      },
    ]);
    expect(push.mock.calls).toContainEqual([
      guest.userId,
      {
        title: author.name,
        body: 'あなたのコメントに返信しました',
        data: { type: COMMENT_NOTICE, commentId: answer.id },
      },
    ]);
  });

  it('同じ料理にレビューが多くても、投稿に、コメントの付いたレビューを 1 件だけ添える', async () => {
    const { reviewId, author, mediaId } = await reviewed();
    const [guest, other] = [await createPerson(), await createPerson()];
    const { dish_id } = await api.db.dish_reviews.findUniqueOrThrow({
      where: { id: reviewId },
    });
    const writeOthers = (from: number, days: number) =>
      api.db.dish_reviews.createMany({
        data: Array.from({ length: 6 }, (_, i) => ({
          dish_id,
          comment: `ほかの人のレビュー${from + i}`,
          original_language_code: 'ja',
          user_id: other.userId,
          rating: 4,
          created_at: new Date(Date.now() + days * 86_400_000),
        })),
      });
    const reviewsOf = async () => {
      const [{ dishMediaEntries }] = await noticesOf(author);
      expect(dishMediaEntries?.dish_media.id).toBe(mediaId);
      return dishMediaEntries!.dish_reviews;
    };
    await comment(guest, reviewId, 'コメント');

    // 上限（6 件）に入っている間は、重ねて付けない
    await writeOthers(1, 1);
    expect(
      (await reviewsOf()).filter(({ id }) => id === reviewId),
    ).toHaveLength(1);

    await writeOthers(7, -1);
    const shown = (await reviewsOf()).filter(({ id }) => id === reviewId);
    expect(shown).toMatchObject([
      {
        username: author.name,
        comment: 'おいしい',
        rating: 5,
        isMine: true,
        commentCount: 1,
      },
    ]);
  });

  it('同じコメントの送信し直しと、通知の処理の再実行では、既読の通知を未読に戻さない', async () => {
    const { reviewId, author } = await reviewed();
    const guest = await createPerson();
    const id = randomUUID();
    const unread = async () =>
      (
        (await author.call('get', '/v1/notifications/unread-count')).body
          .data as { unread: number }
      ).unread;
    await comment(guest, reviewId, 'コメント', { id });
    expect(await unread()).toBe(1);
    await author.call('post', '/v1/notifications/mark-all-read');
    const before = await noticesOf(author);
    expect((await comment(guest, reviewId, 'コメント', { id })).status).toBe(
      201,
    );
    // 通知の処理は、成功した後に、もう一度実行される場合がある
    const [payload] = jest.mocked(
      CloudTasksService.prototype.enqueueNotification,
    ).mock.calls[0];
    await CloudTasksService.prototype.enqueueNotification(payload);
    expect(await unread()).toBe(0);
    expect(await noticesOf(author)).toEqual(before);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('通知の依頼に失敗したコメントは、送信し直すと知らせる', async () => {
    const { reviewId, author } = await reviewed();
    const guest = await createPerson();
    const id = randomUUID();
    jest
      .mocked(CloudTasksService.prototype.enqueueNotification)
      .mockRejectedValueOnce(new Error('unavailable'));
    for (let i = 0; i < 2; i++)
      expect((await comment(guest, reviewId, 'コメント', { id })).status).toBe(
        201,
      );
    expect(await kindsOf(author)).toEqual(['comment']);
  });

  it('同じ投稿への反応の通知を同時に処理しても、失敗せず、1 件の通知にまとめる', async () => {
    const { mediaId, author } = await reviewed();
    const actors = await Promise.all(Array.from({ length: 8 }, createPerson));
    const like = ({ userId }: Person) =>
      CloudTasksService.prototype.enqueueNotification({
        actionType: 'like',
        targetTable: 'dish_media',
        targetId: mediaId,
        actorId: userId,
        idempotencyKey: `like:dish_media:${mediaId}`,
      });
    const results = await Promise.allSettled(actors.map(like));
    expect(results.map(({ status }) => status)).toEqual(
      Array(8).fill('fulfilled'),
    );
    const [notice, ...rest] = await noticesOf(author);
    expect(rest).toEqual([]);
    expect(new Set(notice.actors.map(({ id }) => id)).size).toBe(3);
    // 同時に処理しても、最後に処理した人を先頭にし、途中の人を失わない
    expect(push).toHaveBeenCalledTimes(8);
  });

  it('返信の修正では知らせない。設定で受け取らない人には、一覧にだけ残す', async () => {
    const shop = await reviewed();
    const { reviewId, author } = shop;
    const off = await author.call(
      'patch',
      '/v1/users/me/notification-preferences/comments',
      { enabled: false },
    );
    expect(off.status).toBe(200);
    const { data } = await reply(shop, reviewId, '1 回目');
    await settle();
    await reply(shop, reviewId, '2 回目', { lockNo: data.lockNo });
    await comment(await createPerson(), reviewId, 'コメント');
    expect(await kindsOf(author)).toEqual(['comment', 'store_reply']);
    expect(push).not.toHaveBeenCalled();
  });

  it('届く前に削除した返信・退会した人・ブロックした相手は、知らせない', async () => {
    const shop = await reviewed();
    const { store, reviewId, author } = shop;
    const [blocked, gone] = [await createPerson(), await createPerson()];
    await block(author, blocked);
    await comment(blocked, reviewId, 'ブロックした相手');
    expect(await kindsOf(author)).toEqual([]);

    const drain = jest
      .spyOn(api.get(OutboxDispatcher), 'kick')
      .mockReturnValue();
    await reply(shop, reviewId, '取り消す返信');
    await store.manager.call(
      'delete',
      store.path(`/voices/review/${reviewId}/reply`),
    );
    drain.mockRestore();
    expect(await kindsOf(author)).toEqual([]);

    const { data } = await comment(gone, reviewId, '退会する人');
    await leave(gone);
    push.mockClear();
    await replyTo(shop, data.id, '回答').catch(() => undefined);
    await settle();
    expect(push.mock.calls.map(([userId]) => userId as string)).not.toContain(
      gone.userId,
    );
  });

  it('通知の後にコメントが表示されなくなった場合は、通知の行を残し、中身を付けない', async () => {
    const { reviewId, author } = await reviewed();
    const guest = await createPerson();
    const { data } = await comment(guest, reviewId, 'コメント');
    await removeComment(guest, reviewId, data.id);
    const [notice] = await noticesOf(author);
    expect(notice.notification.action_type).toBe('comment');
    expect(notice.reviewComment).toBeUndefined();
    expect(notice.dishMediaEntries).toBeUndefined();
  });
});

describe('ブロック', () => {
  it('ブロックした人とされた人の双方に、相手のコメントを表示しない。ほかの人には表示する', async () => {
    const { reviewId } = await reviewed();
    const [a, b, c] = [
      await createPerson(),
      await createPerson(),
      await createPerson(),
    ];
    const { data: ofA } = await comment(a, reviewId, 'A');
    await comment(b, reviewId, 'B', { parentCommentId: ofA.id });
    await block(a, b);
    expect(await bodiesFor(a.call, reviewId)).toEqual(['A']);
    const { data } = await listComments(b.call, reviewId);
    expect(data).toMatchObject([
      { body: 'B', replyTo: { id: ofA.id, isAvailable: false } },
    ]);
    expect(await bodiesFor(c.call, reviewId)).toEqual(['A', 'B']);
    const answer = await comment(b, reviewId, '返信', {
      parentCommentId: ofA.id,
    });
    expect(answer.status).toBe(404);
  });

  it('ブロックの一覧は、退会した人を除いて新しい順に返す。解除すると、コメントが表示に戻る', async () => {
    const { reviewId } = await reviewed();
    const [me, first, second, gone] = [
      await createPerson(),
      await createPerson(),
      await createPerson(),
      await createPerson(),
    ];
    await comment(first, reviewId, 'コメント');
    for (const target of [first, second, gone]) await block(me, target);
    await leave(gone);
    const list = async () =>
      (await me.call('get', '/v1/users/me/blocked-users')).body
        .data as QueryMeBlockedUsersResponse;
    expect(await list()).toMatchObject({
      data: [
        { id: second.userId, display_name: second.name },
        { id: first.userId },
      ],
      nextCursor: null,
    });
    expect(await bodiesFor(me.call, reviewId)).toEqual([]);
    const unblock = async () =>
      (await me.call('delete', `/v1/users/me/blocked-users/${first.userId}`))
        .data as { isUnblocked: boolean };
    expect(await unblock()).toEqual({ isUnblocked: true });
    expect(await unblock()).toEqual({ isUnblocked: false });
    expect((await list()).data.map(({ id }) => id)).toEqual([second.userId]);
    expect(await bodiesFor(me.call, reviewId)).toEqual(['コメント']);
  });
});

describe('コメントの通報と審査', () => {
  async function createOperator() {
    const user = createTestUser();
    await api.db.operators.create({
      data: { user_id: user.userId, role: 'support' },
    });
    await passSecondFactor(api, user);
    const call = api.caller({ authorization: `Bearer ${user.token}` });
    return Object.assign(call, { userId: user.userId });
  }
  const report = (call: Caller, targetId: string) =>
    call<{ reportId: string }>('post', '/v1/content-reports', {
      targetType: 'dish_review_comments',
      targetId,
      reasonCode: 'harassment',
    });
  const queue = async (operator: Caller, id: string, status = 'pending') =>
    (
      await operator<OpsContentReport[]>(
        'get',
        `/v1/admin/content-reports?status=${status}&limit=200`,
      )
    ).data.find((item) => item.id === id);
  /** `status` は、操作した画面が表示していた状態 */
  const decide = (operator: Caller, id: string, input: object) =>
    operator('post', `/v1/admin/content-reports/${id}/decision`, {
      status: 'pending',
      ...input,
    });

  it('利用者と店舗がコメントを通報できる。運営が確認し、理由を付けて削除する', async () => {
    const { store, reviewId } = await reviewed();
    const [writer, reader] = [await createPerson(), await createPerson()];
    const { data } = await comment(writer, reviewId, '不適切な内容');
    const sent = await report(reader.call, data.id);
    expect(sent.status).toBe(201);
    expect((await report(reader.call, data.id)).data.reportId).toBe(
      sent.data.reportId,
    );
    const flagged = await store.manager.call(
      'post',
      store.path(`/voices/comment/${data.id}/flag`),
      { reason: 'spam' },
    );
    expect(flagged.status).toBe(204);
    expect(
      (
        (await reader.call('get', '/v1/users/me/content-reports')).body
          .data as QueryMeContentReportsResponse
      ).data,
    ).toMatchObject([{ targetType: 'dish_review_comments' }]);

    const operator = await createOperator();
    const { reportId } = sent.data;
    expect(await queue(operator, reportId)).toMatchObject({
      kind: 'comment',
      comment: '不適切な内容',
      rating: null,
      restaurantName: '料理の試験の店舗',
      isFromStore: false,
      isRemoved: false,
      isStoreReply: false,
    });
    expect(
      (await decide(operator, reportId, { decision: 'remove' })).status,
    ).toBe(400);
    const removal = { decision: 'remove', note: '規約に反するため' };
    expect((await decide(operator, reportId, removal)).status).toBe(204);
    expect((await decide(operator, reportId, removal)).status).toBe(409);
    expect(await queue(operator, reportId, 'done')).toMatchObject({
      status: 'actioned',
      isRemoved: true,
    });
    expect(await bodiesFor(reader.call, reviewId)).toEqual([]);
    // 同じコメントへの、店舗からの通報は残る。削除済みでも、対応済みにできる
    const rest = await api.db.content_reports.findFirstOrThrow({
      where: { target_id: data.id, status: 'pending' },
    });
    expect(await queue(operator, rest.id)).toMatchObject({
      isFromStore: true,
      isRemoved: true,
    });
    expect((await decide(operator, rest.id, removal)).status).toBe(204);
    // どちらの通報にも、対応した担当者が残る。通報者には見せない
    expect(
      await api.db.content_reports.findMany({
        where: { target_id: data.id },
        select: { status: true, resolved_by: true },
      }),
    ).toEqual([
      { status: 'actioned', resolved_by: operator.userId },
      { status: 'actioned', resolved_by: operator.userId },
    ]);
    const own = await reader.call('get', '/v1/users/me/content-reports');
    expect(JSON.stringify(own.body)).not.toContain(operator.userId);
    expect(JSON.stringify(own.body)).not.toContain('規約に反するため');
  });

  it('通報に対応した担当者を 1 人だけ記録する。確認の依頼では記録せず、同時に対応した場合は先の 1 人とする', async () => {
    const { reviewId } = await reviewed();
    const [writer, reader] = [await createPerson(), await createPerson()];
    const { data } = await comment(writer, reviewId, '確認が必要な内容');
    const { reportId } = (await report(reader.call, data.id)).data;
    const [first, second] = [await createOperator(), await createOperator()];
    const resolved = async () =>
      api.db.content_reports.findUniqueOrThrow({
        where: { id: reportId },
        select: { status: true, resolved_by: true },
      });
    expect(
      (await decide(first, reportId, { decision: 'escalate' })).status,
    ).toBe(204);
    expect(await resolved()).toEqual({
      status: 'reviewing',
      resolved_by: null,
    });
    const status = 'reviewing';
    const results = await Promise.all([
      decide(first, reportId, { decision: 'keep', status }),
      decide(second, reportId, {
        decision: 'remove',
        note: '規約に反する',
        status,
      }),
    ]);
    const statuses = results.map((result) => result.status);
    expect([...statuses].sort()).toEqual([204, 409]);
    const isKept = statuses[0] === 204;
    expect(await resolved()).toEqual({
      status: isKept ? 'rejected' : 'actioned',
      resolved_by: (isKept ? first : second).userId,
    });
    // 後の担当者の削除は、取り消される
    expect(await bodiesFor(reader.call, reviewId)).toEqual(
      isKept ? ['確認が必要な内容'] : [],
    );
  });

  it('先の担当者が責任者に確認を依頼した後は、依頼の前の一覧からの継続・削除を断る。コメントは残る', async () => {
    const { reviewId } = await reviewed();
    const [writer, reader] = [await createPerson(), await createPerson()];
    const { data } = await comment(writer, reviewId, '確認が必要な内容');
    const { reportId } = (await report(reader.call, data.id)).data;
    const [first, second] = [await createOperator(), await createOperator()];
    const removal = { decision: 'remove', note: '規約に反するため' };
    const escalated = await decide(first, reportId, { decision: 'escalate' });
    expect(escalated.status).toBe(204);
    for (const input of [removal, { decision: 'keep' }])
      expect(await decide(second, reportId, input)).toMatchObject({
        status: 409,
        code: 'EDITED_BY_OTHERS',
      });
    expect(await queue(second, reportId)).toMatchObject({
      status: 'reviewing',
      isRemoved: false,
    });
    expect(await bodiesFor(reader.call, reviewId)).toEqual([
      '確認が必要な内容',
    ]);
    // 読み直した一覧からは、対応できる
    const again = { ...removal, status: 'reviewing' };
    expect((await decide(second, reportId, again)).status).toBe(204);
    expect(await bodiesFor(reader.call, reviewId)).toEqual([]);

    // 完全に同時の場合も、成功するのは 1 人だけで、結果は成功した操作と一致する
    const next = await comment(writer, reviewId, '同時に対応する内容');
    const other = (await report(reader.call, next.data.id)).data.reportId;
    const results = await Promise.all([
      decide(first, other, { decision: 'escalate' }),
      decide(second, other, removal),
    ]);
    const statuses = results.map(({ status }) => status);
    expect([...statuses].sort()).toEqual([204, 409]);
    expect(await bodiesFor(reader.call, reviewId)).toEqual(
      statuses[0] === 204 ? ['同時に対応する内容'] : [],
    );
  });

  it('確認を依頼したときの運営用メモを、削除の後も残す。店舗への通知には、今回入力した理由だけを書く', async () => {
    const shop = await reviewed();
    const reader = await createPerson();
    await reply(shop, shop.reviewId, '不適切な返信');
    const [row] = await rowsOf(shop.reviewId);
    const operator = await createOperator();
    const { reportId } = (await report(reader.call, row.id)).data;
    for (const input of [
      { decision: 'escalate', note: '店舗に電話で確認した' },
      { decision: 'remove', note: '規約に反するため', status: 'reviewing' },
    ])
      expect((await decide(operator, reportId, input)).status).toBe(204);
    expect((await queue(operator, reportId, 'done'))?.note).toBe(
      '店舗に電話で確認した\n規約に反するため',
    );
    const { data } = await shop.store.owner.call<AlertList>(
      'get',
      '/v1/business/me/alerts',
    );
    expect(data.items[0].body).toContain('理由: 規約に反するため');
    expect(data.items[0].body).not.toContain('店舗に電話で確認した');
  });

  it('会話の途中のコメントを削除しても、残りの順序は変わらず、返信には返信先が無いことを示す', async () => {
    const { reviewId, author } = await reviewed();
    const [writer, reader] = [await createPerson(), await createPerson()];
    const first = (await comment(reader, reviewId, '最初')).data;
    const bad = (await comment(writer, reviewId, '不適切な内容')).data;
    const reply = (
      await comment(author, reviewId, '返信', { parentCommentId: bad.id })
    ).data;
    const other = (
      await comment(author, reviewId, '別の返信', { parentCommentId: first.id })
    ).data;
    const { reportId } = (await report(reader.call, bad.id)).data;
    const operator = await createOperator();
    await nameTestUser(api, operator.userId, '山田 太郎');
    const removed = await decide(operator, reportId, {
      decision: 'remove',
      note: '規約に反するため',
    });
    expect(removed.status).toBe(204);
    const { data } = await listComments(reader.call, reviewId);
    expect(data).toMatchObject([
      { id: first.id, replyTo: null },
      { id: reply.id, replyTo: { id: bad.id, isAvailable: false } },
      { id: other.id, replyTo: { id: first.id, isAvailable: true } },
    ]);
    expect(JSON.stringify(data)).not.toContain('不適切な内容');
    const item = await queue(operator, reportId, 'done');
    expect(item).toMatchObject({
      status: 'actioned',
      resolvedByName: '山田 太郎',
      note: '規約に反するため',
    });
    expect(Date.now() - item!.resolvedMs!).toBeLessThan(60_000);
  });

  it('運営でない利用者と店舗は、通報の一覧の表示も、コメントの削除もできない', async () => {
    const { store, reviewId } = await reviewed();
    const [writer, reader] = [await createPerson(), await createPerson()];
    const { data } = await comment(writer, reviewId, 'コメント');
    const { reportId } = (await report(reader.call, data.id)).data;
    for (const call of [reader.call, store.owner.call]) {
      expect((await call('get', '/v1/admin/content-reports')).status).toBe(404);
      const removal = { decision: 'remove', note: '規約に反するため' };
      expect((await decide(call, reportId, removal)).status).toBe(404);
    }
    expect(await bodiesFor(reader.call, reviewId)).toEqual(['コメント']);
  });

  it('店舗の返信を削除すると、店舗のオーナーに理由を知らせる。口コミは、ここから削除できない', async () => {
    const shop = await reviewed();
    const { store, reviewId } = shop;
    const reader = await createPerson();
    await reply(shop, reviewId, '不適切な返信');
    const [row] = await rowsOf(reviewId);
    const operator = await createOperator();
    const { data } = await report(reader.call, row.id);
    expect((await queue(operator, data.reportId))?.isStoreReply).toBe(true);
    const removal = { decision: 'remove', note: '規約に反するため' };
    expect((await decide(operator, data.reportId, removal)).status).toBe(204);
    expect(await bodiesFor(reader.call, reviewId)).toEqual([]);
    const alerts = await store.owner.call<AlertList>(
      'get',
      '/v1/business/me/alerts',
    );
    const [{ body }] = alerts.data.items;
    for (const text of ['不適切な返信', '規約に反するため', '再度返信できます'])
      expect(body).toContain(text);
    const review = await reader.call<{ reportId: string }>(
      'post',
      '/v1/content-reports',
      { targetType: 'dish_reviews', targetId: reviewId, reasonCode: 'spam' },
    );
    const refused = await decide(operator, review.data.reportId, removal);
    expect(refused.code).toBe('CONTENT_NOT_REMOVABLE');
    expect(await queue(operator, review.data.reportId)).toMatchObject({
      status: 'pending',
      isRemoved: false,
    });
  });

  it('無いコメントは通報できない', async () => {
    const reader = await createPerson();
    expect((await report(reader.call, randomUUID())).status).toBe(404);
  });
});
