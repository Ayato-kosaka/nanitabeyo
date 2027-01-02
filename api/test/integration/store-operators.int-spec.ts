import { randomUUID } from 'node:crypto';
import type { DishCardMedia } from '@shared/contracts/dishes';
import type { InboxList } from '@shared/contracts/inbox';
import type {
  OpsContent,
  OpsContentStop,
  OpsStoreReport,
} from '@shared/contracts/ops';
import type { AlertList } from '@shared/contracts/alerts';
import type { ItemPosts, MenuCatalog } from '@shared/contracts/menus';
import type {
  ChangeRequest,
  ChangeRequestReview,
} from '@shared/contracts/stores';
import type {
  SocialAccountList,
  StoreVideo,
  VideoList,
} from '@shared/contracts/storeVideos';
import type { StoreReport, StoreReportList } from '@shared/contracts/voices';
import {
  type ActorContext,
  BusinessContextService,
  BusinessTransaction,
  type Tx,
} from '../../src/core/business';
import { OutboxDispatcher } from '../../src/core/ledger';
import { OwnershipService } from '../../src/v1/business/stores/ownership.service';
import { PublishChecks } from '../../src/v1/business/stores/publish-checks';
import { SnsOembedService } from '../../src/v1/dish-media-imports/sns-oembed.service';
import {
  lockPosts,
  lockStoreMedia,
} from '../../src/v1/dish-media/store-media-writes';
import { type Caller, startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  changeDish,
  createPost,
  createReader,
  createTestCategories,
  holdResizes,
  newDish,
  openShop as openShopOf,
  readDishes,
  type Shop,
  uploaded,
  visitorOf,
} from './support/menu';
import { inOrder } from './support/race';
import {
  createTestStore,
  nameTestUser,
  passSecondFactor,
} from './support/store';

/**
 * #2377 店舗マスターの運営者（認証・交代・解約・再開）と、店舗の SNS・投稿、運営による掲載の停止。
 * 試験の名前の番号は、設計で確かめた場面の番号。操作は画面と同じ API で行い、一般向けの画面の API で結果を確かめる。
 */
let api: TestApi;
let resizes: ReturnType<typeof holdResizes>;
let operator: { userId: string; call: Caller };
beforeAll(async () => {
  api = await startTestApi();
  resizes = holdResizes(api);
  await createTestCategories(api);
  // 投稿先への問い合わせの応答だけを置き換える
  jest.spyOn(api.get(SnsOembedService), 'fetchMetadata').mockResolvedValue({
    status: 'ok',
    metadata: {
      title: '店舗の投稿',
      description: null,
      authorName: '投稿者',
      authorUrl: null,
      thumbnailUrl: null,
      extractedTexts: [],
    },
    playback: { status: 'playable' },
  } as never);
  const user = createTestUser();
  await api.db.operators.create({
    data: { user_id: user.userId, role: 'admin' },
  });
  await passSecondFactor(api, user);
  await nameTestUser(api, user.userId, '山田 太郎');
  operator = {
    userId: user.userId,
    call: api.caller({ authorization: `Bearer ${user.token}` }),
  };
});
afterAll(() => api.close());
jest.setTimeout(60_000);

const openShop = (isVerified = true) => openShopOf(api, isVerified);
/** 同じ店舗マスターで、認証の前の店舗 */
async function joinShop({ restaurantId }: Shop): Promise<Shop> {
  const store = await createTestStore(api);
  await api.db.stores.update({
    where: { id: store.storeId },
    data: { restaurant_id: restaurantId },
  });
  return { store, restaurantId };
}
const twoShops = async (): Promise<[Shop, Shop]> => {
  const current = await openShop();
  return [current, await joinShop(current)];
};

/** 認証を完了し、店舗マスターの運営者にする。前の運営者がいれば交代する */
const makeOperator = async ({ store }: Shop): Promise<void> => {
  const actor: ActorContext = {
    kind: 'operator',
    userId: operator.userId,
    role: 'admin',
  };
  await api
    .get(BusinessContextService)
    .runAs(actor, () =>
      api
        .get(BusinessTransaction)
        .run((tx) =>
          api
            .get(OwnershipService)
            .move(tx, store.storeId, { actor, userId: operator.userId }),
        ),
    );
};
async function closeOrganization({ store }: Shop) {
  await passSecondFactor(api, store.owner);
  return store.owner.call(
    'post',
    `/v1/business/organizations/${store.organizationId}/close`,
    { confirmName: 'テスト', reason: 'cost', note: null },
  );
}
const restore = ({ store }: Shop) =>
  store.owner.call(
    'post',
    `/v1/business/me/closed-organizations/${store.organizationId}/restore`,
  );
/** 閉店を届け出て、運営が承認する */
async function closeStore({ store }: Shop) {
  await passSecondFactor(api, store.owner);
  const { data } = await store.owner.call<ChangeRequest>(
    'post',
    store.path('/closure-requests'),
    { kind: 'closure', closedOn: '2026-12-31', reason: null },
  );
  const { status } = await operator.call(
    'post',
    `/v1/admin/change-requests/${data.id}/decision`,
    { decision: 'approve', note: null },
  );
  expect(status).toBe(204);
}
/** 解約し、猶予期間の中で再開する */
async function closeAndRestore(shop: Shop) {
  expect((await closeOrganization(shop)).status).toBe(204);
  expect((await restore(shop)).status).toBe(204);
}

// ---- 投稿 ----

/** 投稿の名前 → SNS の側の ID。試験の結果を、投稿の名前で比べる */
const postIds = new Map<string, string>();
const externalId = (name: string): string => {
  const known = postIds.get(name);
  if (known) return known;
  const id = `${7_300_000_000_000_000_000n + BigInt(postIds.size)}`;
  postIds.set(name, id);
  return id;
};
const nameOfPost = (id: string) =>
  [...postIds].find(([, value]) => value === id)?.[0] ?? id;
const urlOf = (name: string) =>
  `https://www.tiktok.com/@mihon/video/${externalId(name)}`;

const add = ({ store }: Shop, name: string, body: object) =>
  store.manager.call<StoreVideo>('post', store.path('/videos'), {
    url: urlOf(name),
    ...body,
  });
/** 投稿を登録する。料理の ID か、料理の種類（Q1 など）を指定する */
async function addPost(shop: Shop, name: string, target: string) {
  const body = target.startsWith('Q')
    ? { dishCategoryId: target }
    : { menuItemIds: [target] };
  const { status, data, code } = await add(shop, name, body);
  expect([status, code]).toEqual([201, null]);
  return data;
}
const videosOf = async ({ store }: Shop) =>
  (await store.manager.call<VideoList>('get', store.path('/videos'))).data;
/** 店舗の下書きに残っている投稿。[投稿の名前, 登録を待つ理由] */
const draftsOf = async (shop: Shop) =>
  (await videosOf(shop)).videos.flatMap(({ url, draftReason }) =>
    draftReason ? [[nameOfPost(url!.split('/').at(-1)!), draftReason]] : [],
  );
const removePost = ({ store }: Shop, id: string) =>
  store.manager.call('delete', store.path(`/videos/${id}`));
const detach = ({ store }: Shop, itemId: string, postId: string) =>
  store.manager.call(
    'delete',
    store.path(`/menu-items/${itemId}/posts/${postId}`),
  );
const removeDish = ({ store }: Shop, id: string) =>
  changeDish(store, id, { isDeleted: true });
/** 削除を取り消し、公開に戻す */
const restoreDish = ({ store }: Shop, id: string) =>
  changeDish(store, id, { isDeleted: false, isPublished: true });
const change = async (shop: Shop, id: string, set: object) => {
  const { status, code } = await changeDish(shop.store, id, set);
  expect([status, code]).toEqual([200, null]);
  await resizes.run();
};

/** 利用者が、投稿を «食べたい» に保存する（SNS の投稿の取り込み） */
const importPost = async (
  { restaurantId }: Shop,
  name: string,
  dishCategoryId = 'Q1',
  reader?: { call: Caller },
) =>
  (reader ?? (await createReader(api))).call<{ dishMediaId: string }>(
    'post',
    '/v1/dish-media/imports',
    { url: urlOf(name), restaurantId, dishCategoryId },
  );

/** 一般向けの店舗詳細に出る写真・投稿。[料理の種類, 料理名（無ければ null）, 出所, 投稿の名前か «写真»] */
async function shown({ restaurantId }: Shop) {
  const visitor = visitorOf(api);
  const { cards } = await readDishes(api, restaurantId);
  const rows: [string, string | null, string, string][] = [];
  for (const card of cards) {
    const { data } = await visitor<DishCardMedia>(
      'get',
      `/v1/restaurants/${restaurantId}/dishes/${card.id}/media`,
    );
    for (const { origin, entry } of data.items) {
      const post = await api.db.dish_media_external_embeddings.findUnique({
        where: { dish_media_id: entry.dish_media.id },
      });
      rows.push([
        card.dishCategoryId,
        card.type === 'registered' ? card.name : null,
        origin,
        post ? nameOfPost(post.external_content_id) : '写真',
      ]);
    }
  }
  return rows.sort((a, b) => (a.join() < b.join() ? -1 : 1));
}
/** 店舗ページの SNS のリンク */
const socialOf = async ({ restaurantId }: Shop) =>
  (
    await api.db.restaurant_links.findMany({
      where: {
        restaurant_id: restaurantId,
        kind: { in: ['instagram', 'tiktok'] },
        hidden_at: null,
      },
      orderBy: { value: 'asc' },
    })
  ).map(({ value, source }) => [value.split('/').at(-1), source]);
const addAccount = ({ store }: Shop, account: string) =>
  store.manager.call('post', store.path('/social-accounts'), {
    platform: 'tiktok',
    account,
  });
const accountsOf = async ({ store }: Shop) =>
  (
    await store.manager.call<SocialAccountList>(
      'get',
      store.path('/social-accounts'),
    )
  ).data;
const removeAccount = ({ store }: Shop, account: string) =>
  store.manager.call(
    'delete',
    store.path(
      `/social-accounts?platform=tiktok&url=${encodeURIComponent(`https://www.tiktok.com/${account}`)}`,
    ),
  );

// ---- 店舗情報の誤りの報告 ----

/** お客様が報告を送り、報告の ID を返す */
async function reported(
  { restaurantId }: Shop,
  field: string,
  proposedValue?: string,
): Promise<string> {
  const { data } = await visitorOf(api)<{ reportId: string }>(
    'post',
    '/v1/restaurant-reports',
    { restaurantId, field, proposedValue },
  );
  return data.reportId;
}
const answerReport = (
  { store }: Shop,
  id: string,
  answer: string,
  name?: string,
) =>
  store.manager.call<StoreReport>(
    'post',
    store.path(`/voices/reports/${id}/answer`),
    { answer, name },
  );
const reportsOf = async ({ store }: Shop) =>
  (
    await store.manager.call<StoreReportList>(
      'get',
      store.path('/voices/reports'),
    )
  ).data.reports;
/** 受付箱にある、誤りの報告の項目名 */
const inboxOf = async ({ store }: Shop, status: 'open' | 'done') =>
  (
    await store.manager.call<InboxList>(
      'get',
      store.path(`/inbox?status=${status}&kind=correction`),
    )
  ).data.items
    .map(({ payload }) => payload.field)
    .toSorted();

// ---- 運営 ----

const stopPost = (id: string) =>
  operator.call('post', `/v1/admin/contents/post/${id}/unpublish`, {
    reason: '権利者から申し出があったため',
  });
const stopsOf = async (kind: OpsContentStop['kind'], count: number) => {
  const { data } = await operator.call<{ items: OpsContentStop[] }>(
    'get',
    '/v1/admin/content-stops',
  );
  return data.items.filter((stop) => stop.kind === kind).slice(0, count);
};
const lift = ({ id }: OpsContentStop) =>
  operator.call('delete', `/v1/admin/content-stops/${id}`);
const stopPhoto = (id: string) =>
  operator.call('post', `/v1/admin/contents/menu_photo/${id}/unpublish`, {
    reason: '料理の写真ではないため',
  });
/** 運営の審査の一覧にある、この店舗の写真・投稿 */
const contentsOf = async ({ store }: Shop) =>
  (
    await operator.call<{ items: OpsContent[] }>(
      'get',
      '/v1/admin/contents?limit=100',
    )
  ).data.items.filter(({ storeId }) => storeId === store.storeId);

describe('運営者ではない店舗の下書き', () => {
  it('認証の前に登録した投稿は下書きに保存し、現在の運営者の表示を変えない。認証が完了すると、自分の料理に付いて表示する (番号 418・419・420)', async () => {
    const current = await openShop();
    const old = await newDish(current.store, { name: '鶏' });
    await addPost(current, 'both', old.id);
    const next = await joinShop(current);
    const dish = await newDish(next.store, { name: '新鶏' });
    expect(await addPost(next, 'both', dish.id)).toMatchObject({
      draftReason: 'pending',
      menuItemIds: [dish.id],
      dishName: '唐揚げ',
    });
    await addPost(next, 'own', dish.id);
    expect(await draftsOf(next)).toEqual([
      ['own', 'pending'],
      ['both', 'pending'],
    ]);
    expect(await shown(current)).toEqual([['Q1', '鶏', 'added', 'both']]);

    await makeOperator(next);
    expect(await shown(next)).toEqual([
      ['Q1', '新鶏', 'added', 'both'],
      ['Q1', '新鶏', 'added', 'own'],
    ]);
    expect(await draftsOf(next)).toEqual([]);
    expect(await draftsOf(current)).toEqual([['both', 'pending']]);
    // 登録元は、認証済みの店舗だけになる (番号 440)
    expect(
      await api.db.dish_media.count({
        where: { added_by_store_id: current.store.storeId },
      }),
    ).toBe(0);
  });

  it('お客様の投稿は、認証の前でも料理に付く。現在の運営者が追加した投稿は直接には付かず、URL での登録が下書きになる (番号 422)', async () => {
    const current = await openShop();
    const theirs = await addPost(current, 'f-store', 'Q1');
    const { data: guest } = await importPost(current, 'f-guest');
    const next = await joinShop(current);
    const dish = await newDish(next.store, { name: '新鶏' });
    const attach = (postId: string) =>
      next.store.manager.call(
        'put',
        next.store.path(`/menu-items/${dish.id}/posts/${postId}`),
      );
    expect((await attach(guest.dishMediaId)).status).toBe(204);
    expect((await attach(theirs.id)).status).toBe(404);
    await addPost(next, 'f-store', dish.id);
    expect(await draftsOf(next)).toEqual([['f-store', 'pending']]);
    await makeOperator(next);
    expect(await shown(next)).toEqual([
      ['Q1', '新鶏', 'added', 'f-store'],
      ['Q1', '新鶏', 'guest', 'f-guest'],
    ]);
  });

  it('下書きの投稿も、登録済みの投稿と同じ操作で、料理を入れ替え、外せる', async () => {
    const shop = await joinShop(await openShop());
    const [first, second] = [
      await newDish(shop.store, { name: '鶏' }),
      await newDish(shop.store, { name: '手羽' }),
    ];
    const draft = await addPost(shop, 'draft', first.id);
    const choose = (id: string, menuItemIds: string[]) =>
      shop.store.manager.call<StoreVideo | null>(
        'patch',
        shop.store.path(`/videos/${id}`),
        { menuItemIds },
      );
    expect((await choose(draft.id, [second.id])).data).toMatchObject({
      id: draft.id,
      menuItemIds: [second.id],
    });
    // 別の種類の料理には付けられない
    const yakitori = await newDish(shop.store, {
      name: '串',
      dishCategoryId: 'Q2',
    });
    expect((await choose(draft.id, [yakitori.id])).code).toBe(
      'CATEGORY_MISMATCH',
    );
    expect((await removePost(shop, draft.id)).status).toBe(204);
    expect((await videosOf(shop)).videos).toEqual([]);
    expect((await removePost(shop, draft.id)).status).toBe(404);
    await makeOperator(shop);
    expect(await shown(shop)).toEqual([]);
  });

  it('同じ投稿を «料理なし» と «料理あり» の両方で登録した場合は、«料理あり» だけを残す (番号 462)', async () => {
    const shop = await joinShop(await openShop());
    const dish = await newDish(shop.store, { name: '鶏' });
    await addPost(shop, 'twice', 'Q1');
    await addPost(shop, 'twice', dish.id);
    const { videos } = await videosOf(shop);
    expect(videos).toMatchObject([{ menuItemIds: [dish.id] }]);
    // 料理から外すと、投稿も残らない。認証済みの店舗の場合と同じ
    expect((await removePost(shop, videos[0].id)).status).toBe(204);
    await makeOperator(shop);
    expect(await shown(shop)).toEqual([]);
  });

  it('登録できない投稿があっても認証は完了し、理由とともに下書きに残る。停止の解除で登録する (番号 424・426)', async () => {
    const current = await openShop();
    const shop = await joinShop(current);
    const [deleted, blank, stopped, plain] = [
      await newDish(shop.store, { name: '削除' }),
      await newDish(shop.store, { name: '空欄' }),
      await newDish(shop.store, { name: '停止' }),
      await newDish(shop.store, { name: '通常' }),
    ];
    await addPost(shop, 'd-deleted', deleted.id);
    await addPost(shop, 'd-blank', blank.id);
    await addPost(shop, 'd-stopped', stopped.id);
    await addPost(shop, 'd-plain', plain.id);
    await removeDish(shop, deleted.id);
    await change(shop, blank.id, { isPublished: false, dishCategoryId: null });
    const theirs = await addPost(current, 'd-stopped', 'Q1');
    expect((await stopPost(theirs.id)).status).toBe(204);

    await makeOperator(shop);
    expect(await shown(shop)).toEqual([['Q1', '通常', 'added', 'd-plain']]);
    expect((await draftsOf(shop)).toSorted()).toEqual([
      ['d-blank', 'no_category'],
      ['d-deleted', 'item_deleted'],
      ['d-stopped', 'stopped'],
    ]);
    const [stop] = await stopsOf('post', 1);
    expect((await lift(stop)).status).toBe(204);
    await change(shop, blank.id, { isPublished: true, dishCategoryId: 'Q2' });
    expect((await restoreDish(shop, deleted.id)).status).toBe(200);
    expect(await shown(shop)).toEqual([
      ['Q1', '停止', 'added', 'd-stopped'],
      ['Q1', '削除', 'added', 'd-deleted'],
      ['Q1', '通常', 'added', 'd-plain'],
      ['Q2', '空欄', 'added', 'd-blank'],
    ]);
    expect(await draftsOf(shop)).toEqual([]);
  });

  it('登録できなかった投稿は、店舗が料理か料理の種類を選択すると登録する。残った下書きを削除しても、登録は外れない', async () => {
    const shop = await joinShop(await openShop());
    const [deleted, plain] = [
      await newDish(shop.store, { name: '削除' }),
      await newDish(shop.store, { name: '通常' }),
    ];
    const old = `test-${randomUUID().slice(0, 8)}`;
    await api.db.$executeRaw`
      INSERT INTO dish_categories (id, label_en, labels, image_url, tags)
      VALUES (${old}, 'Old', '{}'::jsonb, '', '{}')`;
    await addPost(shop, 'p-deleted', deleted.id);
    expect(
      (await add(shop, 'p-old', { dishCategoryId: old })).data,
    ).toMatchObject({ draftReason: 'pending' });
    await removeDish(shop, deleted.id);
    await api.db.dish_categories.delete({ where: { id: old } });
    await makeOperator(shop);
    const held = (await videosOf(shop)).videos;
    const heldOf = (reason: string) =>
      held.find(({ draftReason }) => draftReason === reason)!;
    expect(heldOf('item_deleted').menuItemIds).toEqual([]);
    expect(heldOf('no_category').menuItemIds).toEqual([]);

    const chosen = await shop.store.manager.call<StoreVideo>(
      'patch',
      shop.store.path(`/videos/${heldOf('item_deleted').id}`),
      { menuItemIds: [plain.id] },
    );
    expect(chosen.data).toMatchObject({
      draftReason: null,
      menuItemIds: [plain.id],
    });
    await addPost(shop, 'p-old', 'Q2');
    expect((await removePost(shop, heldOf('no_category').id)).status).toBe(204);
    expect(await shown(shop)).toEqual([
      ['Q1', '通常', 'added', 'p-deleted'],
      ['Q2', null, 'added', 'p-old'],
    ]);
    expect(await draftsOf(shop)).toEqual([]);
  });

  it('SNS のアカウントも下書きに保存し、認証が完了すると、外したものを除いて店舗ページに出す (番号 430)', async () => {
    const current = await openShop();
    await addAccount(current, '@before');
    const next = await joinShop(current);
    await addAccount(next, '@after');
    await addAccount(next, '@gone');
    expect((await removeAccount(next, '@gone')).status).toBe(204);
    expect((await accountsOf(next)).accounts).toMatchObject([
      { handle: 'after' },
    ]);
    expect(await socialOf(current)).toEqual([['@before', 'owner']]);
    await makeOperator(next);
    expect(await socialOf(current)).toEqual([['@after', 'owner']]);
  });
});

describe('運営者の交代', () => {
  it('前の運営者の投稿・SNS は表示しない。前の運営者の操作は、新しい運営者の表示を変えない (番号 216・382・383・385・386・396・402・431)', async () => {
    const [before, after] = await twoShops();
    const old = await newDish(before.store, { name: '旧鶏' });
    const same = await addPost(before, 'same', old.id);
    await addPost(before, 'old', old.id);
    await addAccount(before, '@old');
    await makeOperator(after);
    expect(await shown(after)).toEqual([]);
    expect(await socialOf(after)).toEqual([]);

    // 新しい運営者が同じ投稿を登録すると、新しい運営者の投稿になる
    const mine = await addPost(after, 'same', 'Q1');
    expect(mine.id).toBe(same.id);
    await addAccount(after, '@new');
    const expected = [['Q1', null, 'added', 'same']];
    expect(await shown(after)).toEqual(expected);

    // 前の運営者の操作
    expect(
      (await add(before, 'later', { menuItemIds: [old.id] })).data,
    ).toMatchObject({ draftReason: 'pending' });
    expect((await detach(before, old.id, same.id)).status).toBe(204);
    expect((await removeDish(before, old.id)).status).toBe(200);
    await addAccount(before, '@old_later');
    expect((await closeOrganization(before)).status).toBe(204);
    expect(await shown(after)).toEqual(expected);
    expect(await socialOf(after)).toEqual([['@new', 'owner']]);

    expect((await removePost(after, mine.id)).status).toBe(204);
    expect(await shown(after)).toEqual([]);
  });

  it('利用者が保存した投稿は、お客様の投稿として残る (番号 215・303・431)', async () => {
    const [before, after] = await twoShops();
    const dish = await newDish(before.store, { name: '鶏' });
    await addPost(before, 'kept', dish.id);
    await addPost(before, 'unused', dish.id);
    await importPost(before, 'kept');
    expect(await shown(before)).toEqual([
      ['Q1', '鶏', 'added', 'kept'],
      ['Q1', '鶏', 'added', 'unused'],
    ]);
    await makeOperator(after);
    expect(await shown(after)).toEqual([['Q1', null, 'guest', 'kept']]);
  });

  it('A → B → A と替わると、A の投稿と SNS が元の料理に戻る。A が外したものと、B のものは出ない (番号 432・433・458・466)', async () => {
    const [a, b] = await twoShops();
    const [kept, moved, dropped, removed] = [
      await newDish(a.store, { name: '鶏' }),
      await newDish(a.store, { name: '変更' }),
      await newDish(a.store, { name: '取り外し' }),
      await newDish(a.store, { name: '削除' }),
    ];
    await addPost(a, 'r-kept', kept.id);
    await addPost(a, 'r-moved', moved.id);
    const gone = await addPost(a, 'r-dropped', dropped.id);
    await addPost(a, 'r-removed', removed.id);
    await addAccount(a, '@a');
    await addAccount(a, '@a_hidden');
    await removeAccount(a, '@a_hidden');
    await removeDish(a, removed.id);

    await makeOperator(b);
    await addPost(b, 'r-b', 'Q1');
    await addAccount(b, '@b');
    await change(a, moved.id, { dishCategoryId: 'Q2' });
    await detach(a, dropped.id, gone.id);
    expect(await shown(b)).toEqual([['Q1', null, 'added', 'r-b']]);

    await makeOperator(a);
    const back = [
      ['Q1', '鶏', 'added', 'r-kept'],
      ['Q2', '変更', 'added', 'r-moved'],
    ];
    expect(await shown(a)).toEqual(back);
    expect(await socialOf(a)).toEqual([['@a', 'owner']]);
    expect(await draftsOf(b)).toEqual([['r-b', 'pending']]);
    expect(await draftsOf(a)).toEqual([['r-removed', 'item_deleted']]);
    await restoreDish(a, removed.id);
    expect(await shown(a)).toEqual([
      ['Q1', '削除', 'added', 'r-removed'],
      ...back,
    ]);
  });

  it('前の運営者の未処理の申請を取り消し、報告を未回答に戻して引き継ぐ。前の運営者は、申請も回答もできない (番号 392〜395・427〜429)', async () => {
    const [before, after] = await twoShops();
    const visitor = visitorOf(api);
    const { data: report } = await visitor<{ reportId: string }>(
      'post',
      '/v1/restaurant-reports',
      { restaurantId: before.restaurantId, field: 'closed' },
    );
    const answer = ({ store }: Shop, value: string) =>
      store.manager.call<StoreReport>(
        'post',
        store.path(`/voices/reports/${report.reportId}/answer`),
        { answer: value },
      );
    expect((await answer(before, 'accepted')).status).toBe(200);
    await passSecondFactor(api, before.store.owner);
    const requestClosure = () =>
      before.store.owner.call<ChangeRequest>(
        'post',
        before.store.path('/closure-requests'),
        { kind: 'closure', closedOn: '2026-12-31', reason: null },
      );
    // 店舗が閉店を認めた時点で、申請が作られている
    const request = await api.db.store_change_requests.findFirstOrThrow({
      where: { store_id: before.store.storeId },
    });
    expect(request).toMatchObject({ kind: 'closure', status: 'pending' });

    await makeOperator(after);
    const decided = await operator.call(
      'post',
      `/v1/admin/change-requests/${request.id}/decision`,
      { decision: 'approve', note: null },
    );
    expect([decided.status, decided.code]).toEqual([
      409,
      'VERIFICATION_NOT_PENDING',
    ]);
    // 運営の対応済みの一覧で、申請が無くなった理由が分かる
    const handled = await operator.call<ChangeRequestReview[]>(
      'get',
      '/v1/admin/change-requests?status=done&limit=100',
    );
    expect(handled.data.find(({ id }) => id === request.id)).toMatchObject({
      status: 'withdrawn',
      withdrawn: { reason: 'operator_changed' },
      reviewedAt: null,
      reviewedByName: null,
    });
    expect(await closedAt(after)).toBeNull();
    expect((await requestClosure()).code).toBe('STORE_NOT_VERIFIED');
    expect((await answer(before, 'accepted')).code).toBe('STORE_NOT_VERIFIED');
    const { data } = await after.store.manager.call<StoreReportList>(
      'get',
      after.store.path('/voices/reports'),
    );
    expect(data.reports).toMatchObject([{ id: report.reportId, answer: null }]);
    expect((await answer(after, 'disputed')).data).toMatchObject({
      answer: 'disputed',
      status: 'rejected',
    });
  });

  it('引き継いだ報告は、前の店舗の受付箱では対応済みになり、新しい店舗の受付箱に加わる。A に戻ると、A の受付箱で未対応に戻る (番号 392)', async () => {
    const [a, b] = await twoShops();
    const hours = await reported(a, 'opening_hours', '11:00〜20:00');
    const name = await reported(a, 'name');
    const menu = await reported(a, 'menu', '唐揚げは 800 円');
    expect((await answerReport(a, name, 'accepted', '店名')).status).toBe(200);
    expect((await answerReport(a, menu, 'disputed')).status).toBe(200);
    expect(await inboxOf(a, 'open')).toEqual(['opening_hours']);
    await makeOperator(b);
    expect(await inboxOf(a, 'open')).toEqual([]);
    expect(await inboxOf(a, 'done')).toEqual(['menu', 'name', 'opening_hours']);
    // 完了した報告は引き継がない
    expect(await inboxOf(b, 'open')).toEqual(['name', 'opening_hours']);
    expect(await inboxOf(b, 'done')).toEqual([]);
    expect((await answerReport(b, hours, 'disputed')).status).toBe(200);
    expect(await inboxOf(b, 'open')).toEqual(['name']);
    expect(await inboxOf(b, 'done')).toEqual(['opening_hours']);

    await makeOperator(a);
    expect(await inboxOf(b, 'open')).toEqual([]);
    expect(await inboxOf(b, 'done')).toEqual(['name', 'opening_hours']);
    expect(await inboxOf(a, 'open')).toEqual(['name']);
    expect(await inboxOf(a, 'done')).toEqual(['menu', 'opening_hours']);
    expect(await reportsOf(a)).toMatchObject([
      { id: name, answer: null, status: 'pending' },
      { id: menu, answer: 'disputed' },
    ]);
    // 再び B に替わっても、同じ報告の項目は 1 件のまま
    await makeOperator(b);
    expect(await inboxOf(b, 'open')).toEqual(['name']);
    expect(await inboxOf(a, 'open')).toEqual([]);
    expect(
      await api.db.inbox_items.count({
        where: { store_id: { in: [a.store.storeId, b.store.storeId] } },
      }),
    ).toBe(5);
  });

  it.each([
    ['回答が先', true],
    ['交代が先', false],
  ])(
    '前の店舗の回答と、運営者の交代が同時でも、報告は新しい店舗の受付箱だけに残る。%s (番号 392・393)',
    async (_, isAnswerFirst) => {
      const [a, b] = await twoShops();
      const id = await reported(a, 'closed');
      const answer = () => answerReport(a, id, 'accepted');
      const move = () => makeOperator(b);
      const results = await inOrder<unknown>(
        api,
        (tx) => lockStoreMedia(tx, a.store.storeId),
        isAnswerFirst ? [answer, move] : [move, answer],
      );
      expect(results[isAnswerFirst ? 0 : 1]).toMatchObject(
        isAnswerFirst ? { status: 200 } : { code: 'STORE_NOT_VERIFIED' },
      );
      expect(await inboxOf(a, 'open')).toEqual([]);
      expect(await inboxOf(a, 'done')).toEqual(['closed']);
      expect(await inboxOf(b, 'open')).toEqual(['closed']);
      expect(await reportsOf(b)).toMatchObject([
        { id, answer: null, status: 'pending' },
      ]);
    },
  );

  it('前の運営者・申請中の店舗が登録した投稿は、新しい運営者の種類の変更・ページの非公開・解約の間も、表示に影響しない (番号 386・388・390・411・413)', async () => {
    const [before, after] = await twoShops();
    const old = await newDish(before.store, { name: '旧鶏' });
    await makeOperator(after);
    const applying = await joinShop(before);
    const dish = await newDish(after.store, { name: '新鶏' });
    await addPost(after, 'n-post', dish.id);
    const others = async (target: string) => {
      for (const other of [before, applying])
        expect((await addPost(other, 'n-post', target)).draftReason).toBe(
          'pending',
        );
    };
    await others('Q2');
    await change(after, dish.id, { dishCategoryId: 'Q2' });
    expect(await shown(after)).toEqual([['Q2', '新鶏', 'added', 'n-post']]);

    // ページを一時的に非公開にしている間と、解約の間
    await passSecondFactor(api, after.store.owner);
    const setVisible = (isPublished: boolean) =>
      after.store.owner.call('put', after.store.path('/page/visibility'), {
        isPublished,
      });
    expect((await setVisible(false)).status).toBe(204);
    await addPost(before, 'n-post', old.id);
    expect(await shown(after)).toEqual([]);
    expect((await setVisible(true)).status).toBe(204);
    expect(await shown(after)).toEqual([['Q2', '新鶏', 'added', 'n-post']]);
    expect((await closeOrganization(after)).status).toBe(204);
    await others('Q1');
    expect(await shown(after)).toEqual([]);
    expect((await restore(after)).status).toBe(204);
    expect(await shown(after)).toEqual([['Q2', '新鶏', 'added', 'n-post']]);
  });

  it('B が同じ投稿の行を別の種類へ移した後に A へ戻っても、A の料理の投稿が戻る (番号 459・463)', async () => {
    const [a, b] = await twoShops();
    const dish = await newDish(a.store, { name: '鶏' });
    await addPost(a, 'm-post', dish.id);
    await addPost(a, 'm-twice', dish.id);
    await removeDish(a, dish.id);
    await addPost(a, 'm-twice', 'Q1');
    await makeOperator(b);
    const theirs = await newDish(b.store, { name: 'B の鶏' });
    await addPost(b, 'm-post', theirs.id);
    await change(b, theirs.id, { dishCategoryId: 'Q2' });
    expect(await shown(b)).toEqual([['Q2', 'B の鶏', 'added', 'm-post']]);

    await makeOperator(a);
    expect(await shown(a)).toEqual([['Q1', null, 'added', 'm-twice']]);
    await restoreDish(a, dish.id);
    expect(await shown(a)).toEqual([
      ['Q1', '鶏', 'added', 'm-post'],
      ['Q1', '鶏', 'added', 'm-twice'],
    ]);
  });

  it('同じ投稿を «料理あり» と、別の種類の «料理なし» の両方に登録している場合、交代の後も、どちらも同じ形で戻る (番号 467)', async () => {
    const [a, b] = await twoShops();
    const dish = await newDish(a.store, { name: '鶏' });
    await addPost(a, 'y-post', dish.id);
    await change(a, dish.id, { dishCategoryId: 'Q2' });
    await addPost(a, 'y-post', 'Q1');
    const both = [
      ['Q1', null, 'added', 'y-post'],
      ['Q2', '鶏', 'added', 'y-post'],
    ];
    expect(await shown(a)).toEqual(both);
    await makeOperator(b);
    expect(await shown(b)).toEqual([]);
    await makeOperator(a);
    expect(await shown(a)).toEqual(both);
  });

  it('種類を変えて戻した後に料理から外した投稿は、料理の削除と取り消し、交代を繰り返しても出ない (番号 464・465)', async () => {
    const [a, b] = await twoShops();
    const dish = await newDish(a.store, { name: '鶏' });
    await addPost(a, 't-post', dish.id);
    await makeOperator(b);
    await change(a, dish.id, { dishCategoryId: 'Q2' });
    await makeOperator(a);
    expect(await shown(a)).toEqual([['Q2', '鶏', 'added', 't-post']]);
    const [{ id }] = (await videosOf(a)).videos;
    expect((await detach(a, dish.id, id)).status).toBe(204);
    await change(a, dish.id, { dishCategoryId: 'Q1' });
    // 料理を削除し、取り消しても、外した投稿は戻らない
    await removeDish(a, dish.id);
    await restoreDish(a, dish.id);
    expect(await shown(a)).toEqual([]);
    await makeOperator(b);
    await makeOperator(a);
    expect(await shown(a)).toEqual([]);
  });

  it('種類を空欄にした料理を、交代の間に削除した場合、投稿は、戻った後も表示せず、下書きに残る (番号 460)', async () => {
    const [a, b] = await twoShops();
    const dish = await newDish(a.store, { name: '鶏' });
    await addPost(a, 'e-post', dish.id);
    await change(a, dish.id, { isPublished: false, dishCategoryId: null });
    await makeOperator(b);
    await removeDish(a, dish.id);
    await makeOperator(a);
    expect(await shown(a)).toEqual([]);
    expect(await draftsOf(a)).toEqual([['e-post', 'item_deleted']]);
  });

  it('当社が対応中の報告（チケットの番号がある）は、交代しても引き継がない (番号 436)', async () => {
    const [before, after] = await twoShops();
    const report = async () =>
      (
        await visitorOf(api)<{ reportId: string }>(
          'post',
          '/v1/restaurant-reports',
          { restaurantId: before.restaurantId, field: 'closed' },
        )
      ).data.reportId;
    const [ours, theirs] = [await report(), await report()];
    await api.db.restaurant_reports.update({
      where: { id: ours },
      data: { github_issue_number: 1 },
    });
    await makeOperator(after);
    const storeOf = async (id: string) =>
      (await api.db.restaurant_reports.findUniqueOrThrow({ where: { id } }))
        .store_id;
    expect(await storeOf(ours)).toBe(before.store.storeId);
    expect(await storeOf(theirs)).toBe(after.store.storeId);
  });

  it('交代の後に停止を解除しても、新しい運営者が追加していない投稿は出ない (番号 437)', async () => {
    const [before, after] = await twoShops();
    const post = await addPost(before, 'u-stopped', 'Q1');
    await stopPost(post.id);
    await makeOperator(after);
    const [stop] = await stopsOf('post', 1);
    expect((await lift(stop)).status).toBe(204);
    expect(await shown(after)).toEqual([]);
    expect((await videosOf(after)).videos).toEqual([]);
  });

  const closedAt = async ({ restaurantId }: Shop) => {
    const [row] = await api.db.$queryRaw<{ closed_at: Date | null }[]>`
      SELECT closed_at FROM restaurants WHERE id = ${restaurantId}::uuid`;
    return row.closed_at;
  };
});

describe('投稿者が選択した料理', () => {
  /** 利用者が投稿し、自分で料理を選択できる投稿 */
  async function authored({ restaurantId }: Shop, name: string) {
    const author = await createReader(api);
    const id = await createPost(api, restaurantId, { userId: author.userId });
    const { dish_id } = await api.db.dish_media.update({
      where: { id },
      data: { render_type: 'external_embed', media_path: null },
    });
    await api.db.dish_media_external_embeddings.create({
      data: {
        dish_media_id: id,
        dish_id,
        provider: 'tiktok',
        external_content_id: externalId(name),
        canonical_url: urlOf(name),
      },
    });
    return {
      id,
      select: async (itemId: string | null) => {
        const path = `/v1/dish-media/${id}/menu-item`;
        const input = { menuItemId: itemId };
        expect((await author.call('put', path, input)).status).toBe(200);
      },
    };
  }
  /** 投稿者が料理 «選択» を選択しているため、店舗が料理 «鶏» に登録した投稿が下書きに残っている状態 */
  async function heldByAuthor(name: string) {
    const [before, shop] = await twoShops();
    const dish = await newDish(shop.store, { name: '鶏', isPublished: false });
    await addPost(shop, name, dish.id);
    await change(shop, dish.id, { dishCategoryId: null });
    await makeOperator(shop);
    // 種類が空欄の間に、投稿者が店舗の別の料理を選択する
    const chosen = await newDish(shop.store, { name: '選択' });
    const post = await authored(before, name);
    await post.select(chosen.id);
    await change(shop, dish.id, { dishCategoryId: 'Q1', isPublished: true });
    expect(await draftsOf(shop)).toEqual([[name, 'by_author']]);
    expect(await shown(shop)).toEqual([['Q1', '選択', 'guest', name]]);
    return { shop, dish, chosen, post };
  }
  const settle = () => api.get(OutboxDispatcher).drain();
  const candidatesOf = async ({ store }: Shop, itemId: string) =>
    (
      await store.manager.call<ItemPosts>(
        'get',
        store.path(`/menu-items/${itemId}/posts`),
      )
    ).data.candidates.items.map(({ id }) => id);
  const attach = async ({ store }: Shop, itemId: string, postId: string) => {
    const path = store.path(`/menu-items/${itemId}/posts/${postId}`);
    const { status, code } = await store.manager.call('put', path);
    return [status, code];
  };

  it('投稿者の ID がある投稿は、非表示の後に店舗が登録しても、投稿者の投稿のまま料理に付け、運営者の交代も完了する', async () => {
    const [shop, next] = await twoShops();
    const post = await authored(shop, 'owned');
    const hide = () =>
      api.db.dish_media.update({
        where: { id: post.id },
        data: { deleted_at: new Date() },
      });
    await hide();
    await addPost(
      shop,
      'owned',
      (await newDish(shop.store, { name: '鶏' })).id,
    );
    expect(await shown(shop)).toEqual([['Q1', '鶏', 'guest', 'owned']]);
    // 認証の前に登録した下書きを、交代のときに登録する
    await addPost(
      next,
      'owned',
      (await newDish(next.store, { name: '新鶏' })).id,
    );
    await hide();
    await makeOperator(next);
    expect(await shown(next)).toEqual([['Q1', '新鶏', 'guest', 'owned']]);
    expect(await draftsOf(next)).toEqual([]);
  });

  it('前の運営者の料理を選択していた投稿には、新しい運営者が料理を付けられる。交代で戻ると、投稿者の選択を優先する', async () => {
    const [before, after] = await twoShops();
    const old = await newDish(before.store, { name: '旧鶏' });
    const post = await authored(before, 'c-moved');
    await post.select(old.id);
    const theirs = await newDish(after.store, { name: '新鶏' });
    // 運営者の料理を選択している間は、ほかの店舗の候補にも出さない
    expect(await candidatesOf(after, theirs.id)).toEqual([]);
    expect(await attach(after, theirs.id, post.id)).toEqual([
      409,
      'LINKED_BY_AUTHOR',
    ]);

    await makeOperator(after);
    expect(await candidatesOf(after, theirs.id)).toEqual([post.id]);
    expect(await attach(after, theirs.id, post.id)).toEqual([204, null]);
    expect(await shown(after)).toEqual([['Q1', '新鶏', 'guest', 'c-moved']]);
    expect(await candidatesOf(after, theirs.id)).toEqual([]);

    await makeOperator(before);
    const other = await newDish(before.store, { name: '別の鶏' });
    expect(await candidatesOf(before, other.id)).toEqual([]);
    expect(await attach(before, other.id, post.id)).toEqual([
      409,
      'LINKED_BY_AUTHOR',
    ]);
    expect(await shown(before)).toEqual([['Q1', '旧鶏', 'guest', 'c-moved']]);
  });

  it('削除した料理を選択していた投稿には、店舗が別の料理を付けられる。削除を取り消すと、投稿者の選択を優先する', async () => {
    const shop = await openShop();
    const other = await newDish(shop.store, { name: '別の鶏' });
    const chosen = await newDish(shop.store, { name: '鶏' });
    const post = await authored(shop, 'c-deleted');
    await post.select(chosen.id);
    expect(await candidatesOf(shop, other.id)).toEqual([]);
    await removeDish(shop, chosen.id);
    expect(await candidatesOf(shop, other.id)).toEqual([post.id]);
    expect(await attach(shop, other.id, post.id)).toEqual([204, null]);
    expect(await shown(shop)).toEqual([['Q1', '別の鶏', 'guest', 'c-deleted']]);
    // 削除を取り消すと、投稿者の選択を優先する
    await restoreDish(shop, chosen.id);
    expect(await shown(shop)).toEqual([['Q1', '鶏', 'guest', 'c-deleted']]);
  });

  it('下書きの投稿を登録するとき、前の運営者の料理だけを選択していれば料理に付け、自店の料理を選択していれば理由とともに下書きに残す', async () => {
    const [before, after] = await twoShops();
    const old = await newDish(before.store, { name: '旧鶏' });
    const dish = await newDish(after.store, {
      name: '新鶏',
      isPublished: false,
    });
    for (const name of ['c-first', 'c-second'])
      await addPost(after, name, dish.id);
    const first = await authored(after, 'c-first');
    await first.select(old.id);
    expect(await draftsOf(after)).toEqual([
      ['c-second', 'pending'],
      ['c-first', 'pending'],
    ]);
    await change(after, dish.id, { dishCategoryId: null });
    await makeOperator(after);
    // 種類が空欄の間に、投稿者が自店の別の料理を選択する
    const other = await newDish(after.store, { name: '別の鶏' });
    const second = await authored(after, 'c-second');
    await second.select(other.id);
    await change(after, dish.id, { dishCategoryId: 'Q1', isPublished: true });
    expect(await shown(after)).toEqual([
      ['Q1', '別の鶏', 'guest', 'c-second'],
      ['Q1', '新鶏', 'guest', 'c-first'],
    ]);
    expect(await draftsOf(after)).toEqual([['c-second', 'by_author']]);
  });

  it('投稿者が選択を取り消すと、下書きに残っていた店舗の選択で料理に付ける', async () => {
    const { shop, dish, post } = await heldByAuthor('h-unselect');
    const other = await newDish(shop.store, { name: '別の鶏' });
    // 投稿者が別の料理を選択している間は、下書きに残す
    await post.select(other.id);
    await settle();
    expect(await draftsOf(shop)).toEqual([['h-unselect', 'by_author']]);
    await post.select(null);
    await settle();
    expect(await draftsOf(shop)).toEqual([]);
    expect(await shown(shop)).toEqual([['Q1', '鶏', 'guest', 'h-unselect']]);
    // 登録した後は、店舗がほかの投稿と同じ操作で外せる
    expect((await detach(shop, dish.id, post.id)).status).toBe(204);
    expect(await shown(shop)).toEqual([['Q1', null, 'guest', 'h-unselect']]);
  });

  it('投稿者が店舗と同じ料理を選択し直すと、下書きを終える', async () => {
    const { shop, dish, post } = await heldByAuthor('h-same');
    await post.select(dish.id);
    await settle();
    expect(await draftsOf(shop)).toEqual([]);
    expect(await shown(shop)).toEqual([['Q1', '鶏', 'guest', 'h-same']]);
  });

  it('投稿者が選択した料理を店舗が削除すると、下書きに残っていた店舗の選択で料理に付ける', async () => {
    const { shop, chosen } = await heldByAuthor('h-deleted');
    expect((await removeDish(shop, chosen.id)).status).toBe(200);
    expect(await draftsOf(shop)).toEqual([]);
    expect(await shown(shop)).toEqual([['Q1', '鶏', 'guest', 'h-deleted']]);
    // 削除を取り消すと、投稿者の選択をもう一度優先する
    expect((await restoreDish(shop, chosen.id)).status).toBe(200);
    expect(await shown(shop)).toEqual([['Q1', '選択', 'guest', 'h-deleted']]);
  });

  it('解約の間に投稿者が選択を取り消した場合は、再開のときに登録する', async () => {
    const { shop, post } = await heldByAuthor('h-closed');
    expect((await closeOrganization(shop)).status).toBe(204);
    await post.select(null);
    await settle();
    // 解約の間は、店舗の選択を表示に使わない
    expect(await shown(shop)).toEqual([['Q1', null, 'guest', 'h-closed']]);
    expect((await restore(shop)).status).toBe(204);
    expect(await draftsOf(shop)).toEqual([]);
    expect(await shown(shop)).toEqual([['Q1', '鶏', 'guest', 'h-closed']]);
  });

  it.each([
    ['取り消しが先', true],
    ['削除が先', false],
  ])(
    '投稿者の選択の取り消しと、店舗による選択先の料理の削除が同時でも、店舗の選択で 1 回だけ登録する。%s',
    async (order, isAuthorFirst) => {
      const name = `h-race-${isAuthorFirst}`;
      const { shop, chosen, post } = await heldByAuthor(name);
      const unselect = () => post.select(null);
      const remove = async () => {
        expect((await removeDish(shop, chosen.id)).status).toBe(200);
      };
      await inOrder(
        api,
        async (tx) => {
          await lockStoreMedia(tx, shop.store.storeId);
          await tx.$queryRaw`SELECT id FROM dish_media WHERE id = ${post.id}::uuid FOR UPDATE`;
        },
        isAuthorFirst ? [unselect, remove] : [remove, unselect],
      );
      await settle();
      expect([order, await draftsOf(shop)]).toEqual([order, []]);
      expect(await shown(shop)).toEqual([['Q1', '鶏', 'guest', name]]);
      expect(
        await api.db.restaurant_menu_item_media.count({
          where: { dish_media_id: post.id },
        }),
      ).toBe(1);
    },
  );

  it('店舗が下書きを保存する処理の途中に、投稿者が選択を取り消しても、下書きに残らない', async () => {
    const { shop, post } = await heldByAuthor('h-saving');
    const where = { id: shop.store.storeId };
    const { draft_links } = await api.db.stores.findUniqueOrThrow({ where });
    await api.db.stores.update({ where, data: { draft_links: {} } });
    // 店舗の処理は、投稿者の選択を照合した後に、下書きを保存する。投稿者は、店舗の処理の完了を待たない
    await api.db.$transaction(
      async (tx) => {
        await lockStoreMedia(tx, shop.store.storeId);
        await post.select(null);
        await tx.stores.update({
          where,
          data: { draft_links: draft_links as object },
        });
      },
      { timeout: 20_000 },
    );
    await settle();
    expect(await draftsOf(shop)).toEqual([]);
    expect(await shown(shop)).toEqual([['Q1', '鶏', 'guest', 'h-saving']]);
  });
});

describe('解約と、猶予期間の中の再開', () => {
  it('解約すると、利用者が使っている投稿だけが残る。再開すると、投稿と SNS が同じ料理に戻り、外したものと停止した投稿は戻らない (番号 314〜316・337・338・356)', async () => {
    const shop = await openShop();
    const photo = await uploaded(api, shop.store);
    const dish = await newDish(shop.store, { name: '鶏', media: [photo] });
    await resizes.run();
    await addPost(shop, 'c-kept', dish.id);
    await addPost(shop, 'c-plain', dish.id);
    await addPost(shop, 'c-category', 'Q2');
    const stopped = await addPost(shop, 'c-stopped', dish.id);
    const removed = await addPost(shop, 'c-removed', dish.id);
    await importPost(shop, 'c-kept');
    await removePost(shop, removed.id);
    await addAccount(shop, '@mine');
    await addAccount(shop, '@hidden');
    await removeAccount(shop, '@hidden');

    expect((await closeOrganization(shop)).status).toBe(204);
    expect(await shown(shop)).toEqual([['Q1', null, 'guest', 'c-kept']]);
    expect(await socialOf(shop)).toEqual([]);
    // 解約の間に、運営が停止する
    expect((await stopPost(stopped.id)).status).toBe(204);

    expect((await restore(shop)).status).toBe(204);
    expect(await shown(shop)).toEqual(
      [
        ['Q1', '鶏', 'guest', 'c-kept'],
        ['Q1', '鶏', 'added', 'c-plain'],
        ['Q1', '鶏', 'store', '写真'],
        ['Q2', null, 'added', 'c-category'],
      ].sort((a, b) => (a.join() < b.join() ? -1 : 1)),
    );
    expect(await draftsOf(shop)).toEqual([['c-stopped', 'stopped']]);
    expect(await socialOf(shop)).toEqual([['@mine', 'owner']]);
    await addAccount(shop, '@hidden');
    expect(await socialOf(shop)).toHaveLength(2);
  });

  /** 写真 1 枚と、渡した名前の投稿を、料理 «鶏» に登録した店舗 */
  async function shopWith(...names: string[]) {
    const shop = await openShop();
    const media = [await uploaded(api, shop.store)];
    const dish = await newDish(shop.store, { name: '鶏', media });
    await resizes.run();
    for (const name of names) await addPost(shop, name, dish.id);
    return { shop, dish, photoId: dish.media[0].id };
  }
  /** 審査の一覧の [種類, 投稿の名前か、写真の料理名]。並びは問わない */
  const listed = async (shop: Shop) =>
    (await contentsOf(shop))
      .map(({ kind, title, url }) => [
        kind,
        url ? nameOfPost(url.split('/').at(-1)!) : title,
      ])
      .toSorted();
  const idOf = async (shop: Shop, name: string) =>
    (await contentsOf(shop)).find(({ url }) => url === urlOf(name))!.id;

  it('運営は、解約中の店舗の投稿と写真も停止できる。再開しても表示に戻らず、2 回目の停止は断る (番号 314・315)', async () => {
    const { shop, dish, photoId } = await shopWith('s-a', 's-guest', 's-live');
    // 同じ投稿を別の種類の料理にも登録する。審査の一覧では 1 件にまとめる
    const yakitori = await newDish(shop.store, {
      name: '串',
      dishCategoryId: 'Q2',
    });
    await addPost(shop, 's-a', yakitori.id);
    await importPost(shop, 's-guest');
    expect((await closeOrganization(shop)).status).toBe(204);
    expect(await shown(shop)).toEqual([['Q1', null, 'guest', 's-guest']]);
    const all = [
      ['menu_photo', '鶏'],
      ['post', 's-a'],
      ['post', 's-guest'],
      ['post', 's-live'],
    ];
    expect(await listed(shop)).toEqual(all);

    const [plain, guest] = [
      await idOf(shop, 's-a'),
      await idOf(shop, 's-guest'),
    ];
    for (const stop of [
      () => stopPost(plain),
      () => stopPost(guest),
      () => stopPhoto(photoId),
    ]) {
      expect((await stop()).status).toBe(204);
      expect((await stop()).code).toBe('EDITED_BY_OTHERS');
    }
    expect(await listed(shop)).toEqual([['post', 's-live']]);
    // お客様の投稿として表示が続いていたものも、表示しない
    expect(await shown(shop)).toEqual([]);

    expect((await restore(shop)).status).toBe(204);
    expect(await shown(shop)).toEqual([['Q1', '鶏', 'added', 's-live']]);
    const { data } = await shop.store.manager.call<MenuCatalog>(
      'get',
      shop.store.path('/menu-items'),
    );
    expect(data.items.find(({ id }) => id === dish.id)?.media).toEqual([]);
    expect((await draftsOf(shop)).toSorted()).toEqual([
      ['s-a', 'stopped'],
      ['s-a', 'stopped'],
      ['s-guest', 'stopped'],
    ]);
  });

  it('停止と、停止の解除を、店舗のオーナーに知らせる。解約の間に停止し、解除した投稿は、再開すると元の料理に戻る', async () => {
    const { shop } = await shopWith('n-first', 'n-second');
    const [first, second] = [
      await idOf(shop, 'n-first'),
      await idOf(shop, 'n-second'),
    ];
    expect((await stopPost(first)).status).toBe(204);
    expect((await closeOrganization(shop)).status).toBe(204);
    expect((await stopPost(second)).status).toBe(204);
    for (const stop of await stopsOf('post', 2))
      expect((await lift(stop)).status).toBe(204);
    expect(await shown(shop)).toEqual([]);
    expect((await restore(shop)).status).toBe(204);
    // 解約の前に停止した投稿は、停止したときに料理から外している
    expect(await shown(shop)).toEqual([
      ['Q1', null, 'added', 'n-first'],
      ['Q1', '鶏', 'added', 'n-second'],
      ['Q1', '鶏', 'store', '写真'],
    ]);
    const { data } = await shop.store.owner.call<AlertList>(
      'get',
      '/v1/business/me/alerts',
    );
    const notices = data.items.filter(({ event }) => event === 'store.review');
    expect(notices.map(({ title }) => title).toSorted()).toEqual([
      'SNS の投稿の掲載の停止を解除しました',
      'SNS の投稿の掲載の停止を解除しました',
      'SNS の投稿の掲載を停止しました',
      'SNS の投稿の掲載を停止しました',
    ]);
    for (const { path } of notices)
      expect(path).toBe(`/app/${shop.store.storeId}/videos`);
    // 対象・理由・店舗が行える操作を書く
    const bodyOf = (title: string, name: string) =>
      notices.find(
        (notice) => notice.title === title && notice.body.includes(urlOf(name)),
      )?.body;
    for (const name of ['n-first', 'n-second']) {
      const stopped = bodyOf('SNS の投稿の掲載を停止しました', name);
      expect(stopped).toContain(`対象: 唐揚げ ${urlOf(name)}`);
      expect(stopped).toContain('理由: 権利者から申し出があったため');
      expect(stopped).toContain('同じ投稿は登録できません');
      const lifted = bodyOf('SNS の投稿の掲載の停止を解除しました', name);
      expect(lifted).toContain('停止した理由: 権利者から申し出があったため');
      expect(lifted).toContain('「動画・投稿」の画面で確認してください');
    }
    // 運営の担当者は、店舗に知らせない
    expect(JSON.stringify(notices)).not.toContain(operator.userId);
  });

  it('停止した後に解約し、解約の間に停止を解除した投稿も、運営の一覧に出し、解約の間に再び停止できる (番号 314・315)', async () => {
    const { shop } = await shopWith('l-again', 'l-other');
    expect((await stopPost(await idOf(shop, 'l-again'))).status).toBe(204);
    expect((await closeOrganization(shop)).status).toBe(204);
    const all = [
      ['menu_photo', '鶏'],
      ['post', 'l-other'],
    ];
    expect(await listed(shop)).toEqual(all);
    const [stop] = await stopsOf('post', 1);
    expect((await lift(stop)).status).toBe(204);
    // 再開すると表示に戻るため、解約の間も停止の対象とする
    expect(await shown(shop)).toEqual([]);
    expect(await listed(shop)).toEqual([
      all[0],
      ['post', 'l-again'],
      ['post', 'l-other'],
    ]);
    expect((await stopPost(await idOf(shop, 'l-again'))).status).toBe(204);
    expect(await listed(shop)).toEqual(all);
    expect((await restore(shop)).status).toBe(204);
    expect(await shown(shop)).toEqual([
      ['Q1', '鶏', 'added', 'l-other'],
      ['Q1', '鶏', 'store', '写真'],
    ]);
  });

  const inBothOrders = [
    ['停止が先', true],
    ['停止が後', false],
  ] as const;
  const inTurn = <T>(isFirst: boolean, one: T, other: T) =>
    isFirst ? [one, other] : [other, one];

  it.each(inBothOrders)(
    '投稿・写真の停止と再開が同時でも、停止したものは表示に戻らない。%s (番号 337・338)',
    async (_, isFirst) => {
      const name = `t-restore-${isFirst}`;
      const { shop, photoId } = await shopWith(name);
      expect((await closeOrganization(shop)).status).toBe(204);
      const id = await idOf(shop, name);
      const replies = await inOrder(
        api,
        (tx) => lockPosts(tx, shop.restaurantId, [externalId(name)]),
        inTurn(
          isFirst,
          () => stopPost(id),
          () => restore(shop),
        ),
      );
      expect(replies.map(({ status }) => status)).toEqual([204, 204]);
      expect(await draftsOf(shop)).toEqual(isFirst ? [[name, 'stopped']] : []);
      expect(await shown(shop)).toEqual([['Q1', '鶏', 'store', '写真']]);

      expect((await closeOrganization(shop)).status).toBe(204);
      const photo = await inOrder(
        api,
        (tx) => lockStoreMedia(tx, shop.store.storeId),
        inTurn(
          isFirst,
          () => stopPhoto(photoId),
          () => restore(shop),
        ),
      );
      expect(photo.map(({ status }) => status)).toEqual([204, 204]);
      expect(await shown(shop)).toEqual([]);
    },
  );

  it.each(inBothOrders)(
    '投稿の停止と解約が同時でも、停止は記録され、再開しても表示に戻らない。%s',
    async (_, isFirst) => {
      const name = `t-close-${isFirst}`;
      const { shop } = await shopWith(name);
      const id = await idOf(shop, name);
      await passSecondFactor(api, shop.store.owner);
      const replies = await inOrder(
        api,
        (tx) => lockPosts(tx, shop.restaurantId, [externalId(name)]),
        inTurn(
          isFirst,
          () => stopPost(id),
          () => closeOrganization(shop),
        ),
      );
      expect(replies.map(({ status }) => status)).toEqual([204, 204]);
      expect((await restore(shop)).status).toBe(204);
      expect(await shown(shop)).toEqual([['Q1', '鶏', 'store', '写真']]);
    },
  );

  it('解約中の店舗の同じ投稿を、2 人の担当者が同時に停止・解除しても、片方だけが成立する', async () => {
    const { shop } = await shopWith('t-twice');
    expect((await closeOrganization(shop)).status).toBe(204);
    const id = await idOf(shop, 't-twice');
    const hold = (tx: Tx) =>
      lockPosts(tx, shop.restaurantId, [externalId('t-twice')]);
    const stops = await inOrder(api, hold, [
      () => stopPost(id),
      () => stopPost(id),
    ]);
    expect(stops.map(({ status }) => status)).toEqual([204, 409]);
    const [stop] = await stopsOf('post', 1);
    const lifts = await inOrder(api, hold, [
      () => lift(stop),
      () => lift(stop),
    ]);
    expect(lifts.map(({ status }) => status)).toEqual([204, 409]);
  });

  it('解約の間に利用者が登録した投稿は、お客様の投稿になる。料理名は付かない (番号 361)', async () => {
    const shop = await openShop();
    const dish = await newDish(shop.store, { name: '鶏' });
    await addPost(shop, 'g-closed', dish.id);
    await closeOrganization(shop);
    expect(await shown(shop)).toEqual([]);
    expect((await importPost(shop, 'g-closed')).status).toBe(201);
    expect(await shown(shop)).toEqual([['Q1', null, 'guest', 'g-closed']]);
  });

  it('解約の前と後に削除した料理は、削除を取り消すと、投稿も戻る (番号 357・360・457)', async () => {
    const shop = await openShop();
    const [chicken, wing] = [
      await newDish(shop.store, { name: '鶏' }),
      await newDish(shop.store, { name: '手羽' }),
    ];
    await addPost(shop, 'e-both', chicken.id);
    await addPost(shop, 'e-both', wing.id);
    await addPost(shop, 'e-wing', wing.id);
    await removeDish(shop, wing.id);
    await closeAndRestore(shop);
    expect(await shown(shop)).toEqual([['Q1', '鶏', 'added', 'e-both']]);
    await removeDish(shop, chicken.id);
    expect(await shown(shop)).toEqual([]);
    await restoreDish(shop, wing.id);
    expect(await shown(shop)).toEqual([
      ['Q1', '手羽', 'added', 'e-both'],
      ['Q1', '手羽', 'added', 'e-wing'],
    ]);
  });

  it('料理の種類を空欄にして解約した場合、投稿は、再開の後に種類を選ぶまで下書きに残る (番号 461)', async () => {
    const shop = await openShop();
    const dish = await newDish(shop.store, { name: '鶏' });
    await addPost(shop, 'b-post', dish.id);
    await change(shop, dish.id, { isPublished: false, dishCategoryId: null });
    await closeAndRestore(shop);
    expect(await shown(shop)).toEqual([]);
    expect(await draftsOf(shop)).toEqual([['b-post', 'no_category']]);
    await change(shop, dish.id, { isPublished: true, dishCategoryId: 'Q2' });
    expect(await shown(shop)).toEqual([['Q2', '鶏', 'added', 'b-post']]);
    expect(await draftsOf(shop)).toEqual([]);
  });

  it('運営が閉店の申請を承認した場合は、投稿と SNS を取り下げない。店舗による取り外しは拒否する (番号 399)', async () => {
    const shop = await openShop();
    const post = await addPost(shop, 'o-post', 'Q1');
    await addAccount(shop, '@open');
    await passSecondFactor(api, shop.store.owner);
    const request = await shop.store.owner.call<ChangeRequest>(
      'post',
      shop.store.path('/closure-requests'),
      { kind: 'closure', closedOn: '2026-12-31', reason: null },
    );
    const decided = await operator.call(
      'post',
      `/v1/admin/change-requests/${request.data.id}/decision`,
      { decision: 'approve', note: null },
    );
    expect(decided.status).toBe(204);
    expect(await socialOf(shop)).toEqual([['@open', 'owner']]);
    expect((await removePost(shop, post.id)).code).toBe('STORE_CLOSED');
    expect(
      await api.db.dish_media.findUniqueOrThrow({
        where: { id: post.id },
        select: { added_by_store_id: true, deleted_at: true },
      }),
    ).toEqual({ added_by_store_id: shop.store.storeId, deleted_at: null });
  });

  it('解約した店舗の認証では、ページも下書きも公開しない。再開したときに公開する', async () => {
    const current = await openShop();
    const shop = await joinShop(current);
    const dish = await newDish(shop.store, { name: '鶏' });
    await addPost(shop, 'v-closed', dish.id);
    await addAccount(shop, '@v_closed');
    await closeOrganization(shop);
    await makeOperator(shop);
    expect(await shown(shop)).toEqual([]);
    expect(await socialOf(shop)).toEqual([]);
    expect(
      await api.db.restaurant_profiles.count({
        where: { restaurant_id: shop.restaurantId, is_published: true },
      }),
    ).toBe(0);
    expect((await restore(shop)).status).toBe(204);
    expect(await shown(shop)).toEqual([['Q1', '鶏', 'added', 'v-closed']]);
    expect(await socialOf(shop)).toEqual([['@v_closed', 'owner']]);
  });
});

describe('運営による掲載の停止と解除', () => {
  it('審査の一覧に、店舗が追加した投稿を加える。店舗ページが非公開の間は加えない (番号 200)', async () => {
    const shop = await openShop();
    const post = await addPost(shop, 's-list', 'Q1');
    await importPost(shop, 's-guest');
    const list = async () =>
      (
        await operator.call<{ items: OpsContent[] }>(
          'get',
          '/v1/admin/contents?kind=post&limit=200',
        )
      ).data.items.filter((item) => item.storeId === shop.store.storeId);
    expect(await list()).toMatchObject([
      { id: post.id, title: '唐揚げ', url: urlOf('s-list'), body: null },
    ]);
    await passSecondFactor(api, shop.store.owner);
    await shop.store.owner.call('put', shop.store.path('/page/visibility'), {
      isPublished: false,
    });
    expect(await list()).toEqual([]);
  });

  it('同じ投稿の行をすべて停止し、店舗も利用者も登録し直せない。ほかの店舗では登録できる。解除すると表示に戻る (番号 201〜206・328)', async () => {
    const shop = await openShop();
    const [karaage, yakitori] = [
      await newDish(shop.store, { name: '鶏' }),
      await newDish(shop.store, { name: '串', dishCategoryId: 'Q2' }),
    ];
    const post = await addPost(shop, 's-post', karaage.id);
    await addPost(shop, 's-post', yakitori.id);
    expect((await stopPost(post.id)).status).toBe(204);
    expect((await stopPost(post.id)).code).toBe('EDITED_BY_OTHERS');
    expect(await shown(shop)).toEqual([]);

    const again = await add(shop, 's-post', { menuItemIds: [yakitori.id] });
    expect([again.status, again.code, again.body.details]).toEqual([
      422,
      'VIDEO_NOT_SUPPORTED',
      { reason: 'stopped' },
    ]);
    const imported = await importPost(shop, 's-post');
    expect(imported.status).toBe(400);
    expect(await shown(shop)).toEqual([]);
    const elsewhere = await openShop();
    await addPost(elsewhere, 's-post', 'Q1');
    expect(await shown(elsewhere)).toHaveLength(1);

    const [stop] = await stopsOf('post', 1);
    expect(stop).toMatchObject({
      url: urlOf('s-post'),
      reason: '権利者から申し出があったため',
      stoppedByName: '山田 太郎',
    });
    const record = await api.db.restaurant_media_stops.findUniqueOrThrow({
      where: { id: stop.id },
    });
    expect(record.stopped_by).toBe(operator.userId);
    expect((await lift(stop)).status).toBe(204);
    expect((await lift(stop)).status).toBe(404);
    // 停止したときに料理から外しているため、店舗が付け直す
    expect(await shown(shop)).toEqual([
      ['Q1', null, 'added', 's-post'],
      ['Q2', null, 'added', 's-post'],
    ]);
    await addPost(shop, 's-post', karaage.id);
    expect(await shown(shop)).toContainEqual(['Q1', '鶏', 'added', 's-post']);
  });

  it.each<
    [
      string,
      string | null,
      (shop: Shop, stop: () => Promise<void>) => Promise<void>,
    ]
  >([
    [
      '閉店の承認の後に停止した',
      null,
      async (shop, stop) => {
        await closeStore(shop);
        await stop();
      },
    ],
    [
      '停止の後に閉店が承認された',
      null,
      async (shop, stop) => {
        await stop();
        await closeStore(shop);
      },
    ],
    [
      // 店舗の下書きから登録するため、選択していた料理に付く
      '解約の間に停止し、再開した',
      '鶏',
      async (shop, stop) => {
        expect((await closeOrganization(shop)).status).toBe(204);
        await stop();
        expect((await restore(shop)).status).toBe(204);
      },
    ],
  ])(
    '%s投稿も、停止の解除で表示に戻る。同じ投稿を登録し直しても、解除の前には表示しない',
    async (_, dishName, prepare) => {
      const shop = await openShop();
      const dish = await newDish(shop.store, { name: '鶏' });
      const name = `f-${randomUUID().slice(0, 8)}`;
      await addPost(shop, name, dish.id);
      const [{ id }] = await contentsOf(shop);
      await prepare(shop, async () => {
        expect((await stopPost(id)).status).toBe(204);
      });
      expect(await shown(shop)).toEqual([]);
      expect((await add(shop, name, { menuItemIds: [dish.id] })).code).toMatch(
        /^(VIDEO_NOT_SUPPORTED|STORE_CLOSED)$/,
      );
      expect((await importPost(shop, name)).status).toBe(400);
      expect(await shown(shop)).toEqual([]);
      const [stop] = await stopsOf('post', 1);
      expect((await lift(stop)).status).toBe(204);
      expect(await shown(shop)).toEqual([['Q1', dishName, 'added', name]]);
    },
  );

  it('店舗ページが非公開の間に停止を解除した投稿は、ページを公開すると表示に戻る', async () => {
    const shop = await openShop();
    const post = await addPost(shop, 'f-page', 'Q1');
    await passSecondFactor(api, shop.store.owner);
    const setPage = async (isPublished: boolean) =>
      expect(
        (
          await shop.store.owner.call(
            'put',
            shop.store.path('/page/visibility'),
            { isPublished },
          )
        ).status,
      ).toBe(204);
    expect((await stopPost(post.id)).status).toBe(204);
    await setPage(false);
    const [stop] = await stopsOf('post', 1);
    expect((await lift(stop)).status).toBe(204);
    expect(await shown(shop)).toEqual([]);
    await setPage(true);
    expect(await shown(shop)).toEqual([['Q1', null, 'added', 'f-page']]);
  });

  it('店舗の写真の停止を解除すると、同じ写真を料理に登録し直せる', async () => {
    const shop = await openShop();
    const photo = await uploaded(api, shop.store);
    const dish = await newDish(shop.store, { name: '鶏', media: [photo] });
    await resizes.run();
    const mediaId = dish.media[0].id;
    const stopped = await operator.call(
      'post',
      `/v1/admin/contents/menu_photo/${mediaId}/unpublish`,
      { reason: '料理の写真ではないため' },
    );
    expect(stopped.status).toBe(204);
    const attach = () => changeDish(shop.store, dish.id, { media: [photo] });
    expect((await attach()).status).not.toBe(200);
    const [stop] = await stopsOf('menu_photo', 1);
    expect(stop.reason).toBe('料理の写真ではないため');
    expect((await lift(stop)).status).toBe(204);
    expect(await shown(shop)).toEqual([]);
    const { data } = await shop.store.owner.call<AlertList>(
      'get',
      '/v1/business/me/alerts',
    );
    const notices = data.items.filter(({ event }) => event === 'store.review');
    expect(notices.map(({ body }) => body).toSorted()).toEqual([
      expect.stringMatching(
        /停止を解除しました。\n対象: 唐揚げ\n停止した理由: 料理の写真ではないため\n自動では表示に戻りません。/,
      ),
      expect.stringMatching(
        /停止しました。\n対象: 鶏\n理由: 料理の写真ではないため\n同じ写真・動画は登録できません。/,
      ),
    ]);
    expect((await attach()).status).toBe(200);
    await resizes.run();
    expect(await shown(shop)).toEqual([['Q1', '鶏', 'store', '写真']]);
  });

  it('運営でない人は、停止の一覧の表示も解除もできない', async () => {
    const { store } = await openShop();
    const path = '/v1/admin/content-stops';
    expect((await store.owner.call('get', path)).status).toBe(404);
    expect(
      (await store.owner.call('delete', `${path}/${store.storeId}`)).status,
    ).toBe(404);
  });

  it('店舗が外した投稿を利用者が登録し直すと、お客様の投稿になる。両方が使う投稿を店舗が外しても残る (番号 218・219・361)', async () => {
    const shop = await openShop();
    const alone = await addPost(shop, 'x-alone', 'Q1');
    await removePost(shop, alone.id);
    expect(await shown(shop)).toEqual([]);
    expect((await importPost(shop, 'x-alone')).status).toBe(201);
    const both = await addPost(shop, 'x-both', 'Q1');
    await importPost(shop, 'x-both');
    await removePost(shop, both.id);
    expect(await shown(shop)).toEqual([
      ['Q1', null, 'guest', 'x-alone'],
      ['Q1', null, 'guest', 'x-both'],
    ]);
  });

  it('利用者が先に登録した投稿は、店舗が登録しても、お客様の投稿のまま。料理には付く', async () => {
    const shop = await openShop();
    const dish = await newDish(shop.store, { name: '鶏' });
    const { data: guest } = await importPost(shop, 'x-first');
    await addPost(shop, 'x-first', dish.id);
    expect(await shown(shop)).toEqual([['Q1', '鶏', 'guest', 'x-first']]);
    // 店舗の一覧には、料理を付けたお客様の投稿として入る（登録元は変わらない）
    expect((await videosOf(shop)).videos).toMatchObject([
      { id: guest.dishMediaId, menuItemIds: [dish.id], isGuestPost: true },
    ]);
    expect(await removePost(shop, guest.dishMediaId)).toMatchObject({
      status: 404,
    });

    // 逆に、店舗が追加して表示中の投稿は、利用者が登録しても、店舗が追加した投稿のまま
    const added = await addPost(shop, 'x-store', dish.id);
    const { data: imported } = await importPost(shop, 'x-store');
    expect(imported.dishMediaId).toBe(added.id);
    expect(
      await api.db.dish_media.findMany({
        where: { id: { in: [guest.dishMediaId, added.id] } },
        orderBy: { created_at: 'asc' },
        select: { added_by_store_id: true, deleted_at: true },
      }),
    ).toEqual([
      { added_by_store_id: null, deleted_at: null },
      { added_by_store_id: shop.store.storeId, deleted_at: null },
    ]);
  });
});

describe('同時の操作', () => {
  /** 2 つの操作が必ず通る店舗の鍵を 1 つだけ持つ。2 つ以上を持つと、店舗の ID の順によって、操作の順序が変わる */
  const holding =
    ({ store }: Shop) =>
    (tx: Parameters<typeof lockStoreMedia>[0]) =>
      lockStoreMedia(tx, store.storeId);
  const holdingPost =
    ({ restaurantId }: Shop, name: string) =>
    (tx: Parameters<typeof lockStoreMedia>[0]) =>
      lockPosts(tx, restaurantId, [externalId(name)]);
  const pair = async (): Promise<[Shop, Shop]> => {
    const current = await openShop();
    return [current, await joinShop(current)];
  };

  it('解約の処理中に SNS を外す・登録する操作は、完了を待って拒否する (番号 379・381)', async () => {
    for (const operate of [removeAccount, addAccount]) {
      const shop = await openShop();
      const account = operate === addAccount ? '@later' : '@first';
      await addAccount(shop, '@first');
      await passSecondFactor(api, shop.store.owner);
      const [closed, refused] = await inOrder(api, holding(shop), [
        () => closeOrganization(shop),
        () => operate(shop, account),
      ]);
      expect([closed.status, refused.status]).toEqual([204, 409]);
      expect(await socialOf(shop)).toEqual([]);
      expect((await restore(shop)).status).toBe(204);
      expect(await socialOf(shop)).toEqual([['@first', 'owner']]);
    }
  });

  it('SNS を外している間に解約する場合は、取り外しの完了を待つ。再開の後も、外した SNS は出ない (番号 380)', async () => {
    const shop = await openShop();
    await addAccount(shop, '@first');
    await passSecondFactor(api, shop.store.owner);
    const [removed, closed] = await inOrder(api, holding(shop), [
      () => removeAccount(shop, '@first'),
      () => closeOrganization(shop),
    ]);
    expect([removed.status, closed.status]).toEqual([204, 204]);
    expect((await restore(shop)).status).toBe(204);
    expect(await socialOf(shop)).toEqual([]);
  });

  it('交代の処理中に、前の運営者が行う SNS の登録・取り外しは拒否する (番号 400・401)', async () => {
    const [before, after] = await pair();
    await api.db.restaurant_links.create({
      data: {
        restaurant_id: before.restaurantId,
        kind: 'tiktok',
        value: 'https://www.tiktok.com/@public',
        source: 'open_data',
      },
    });
    const results = await inOrder<{ status: number } | void>(
      api,
      holding(before),
      [
        () => makeOperator(after),
        () => addAccount(before, '@late'),
        () => removeAccount(before, '@public'),
      ],
    );
    expect(results.map((result) => result && result.status)).toEqual([
      undefined,
      409,
      409,
    ]);
    expect(await socialOf(after)).toEqual([['@public', 'open_data']]);
  });

  it('投稿の登録中の交代は登録を待って下書きに移し、交代の処理中の登録は下書きに保存する (番号 446・447)', async () => {
    for (const isFirst of [true, false]) {
      const [before, after] = await pair();
      const dish = await newDish(before.store, { name: '鶏' });
      await addPost(before, 'q-first', dish.id);
      const register = () =>
        add(before, 'q-second', { menuItemIds: [dish.id] });
      const move = () => makeOperator(after);
      const results = await inOrder<{ status: number } | void>(
        api,
        holding(before),
        isFirst ? [register, move] : [move, register],
      );
      expect(results.find((result) => result)?.status).toBe(201);
      expect([isFirst, await shown(after)]).toEqual([isFirst, []]);
      expect((await draftsOf(before)).toSorted()).toEqual([
        ['q-first', 'pending'],
        ['q-second', 'pending'],
      ]);
    }
  });

  it('認証の処理中に登録した投稿は、完了を待って直接登録する。下書きに保存している間の認証は、その投稿も登録する (番号 441・442)', async () => {
    for (const isFirst of [true, false]) {
      const [, after] = await pair();
      const dish = await newDish(after.store, { name: '新鶏' });
      const register = () => add(after, 'w-post', { menuItemIds: [dish.id] });
      const move = () => makeOperator(after);
      await inOrder<unknown>(
        api,
        holding(after),
        isFirst ? [register, move] : [move, register],
      );
      expect([isFirst, await shown(after)]).toEqual([
        isFirst,
        [['Q1', '新鶏', 'added', 'w-post']],
      ]);
      expect(await draftsOf(after)).toEqual([]);
    }
  });

  it('下書きの投稿がある料理の種類の変更・削除と、認証の処理が重なっても、投稿は失われない (番号 443・444・445)', async () => {
    for (const isFirst of [true, false]) {
      const [, after] = await pair();
      const dish = await newDish(after.store, { name: '新鶏' });
      await addPost(after, 'k-post', dish.id);
      const move = () => makeOperator(after);
      const alter = () =>
        changeDish(after.store, dish.id, { dishCategoryId: 'Q2' });
      await inOrder<unknown>(
        api,
        holding(after),
        isFirst ? [alter, move] : [move, alter],
      );
      expect([isFirst, await shown(after)]).toEqual([
        isFirst,
        [['Q2', '新鶏', 'added', 'k-post']],
      ]);
    }
    const [, after] = await pair();
    const dish = await newDish(after.store, { name: '新鶏' });
    await addPost(after, 'k-post', dish.id);
    await inOrder<unknown>(api, holding(after), [
      () => removeDish(after, dish.id),
      () => makeOperator(after),
    ]);
    expect(await shown(after)).toEqual([]);
    expect(await draftsOf(after)).toEqual([['k-post', 'item_deleted']]);
    await restoreDish(after, dish.id);
    expect(await shown(after)).toEqual([['Q1', '新鶏', 'added', 'k-post']]);
  });

  it('運営の停止と、利用者の登録が重なる場合は、停止の完了を待って拒否する (番号 273)', async () => {
    const shop = await openShop();
    const post = await addPost(shop, 'h-post', 'Q1');
    const [stopped, imported] = await inOrder(
      api,
      holdingPost(shop, 'h-post'),
      [() => stopPost(post.id), () => importPost(shop, 'h-post', 'Q2')],
    );
    expect([stopped.status, imported.status]).toEqual([204, 400]);
    expect(await shown(shop)).toEqual([]);
  });

  it('店舗の取り外し・解約・交代と、利用者の登録が重なっても、投稿は利用者の投稿として残る (番号 276・277・448・449)', async () => {
    const cases: [string, (shop: Shop, id: string) => Promise<unknown>][] = [
      ['取り外し', removePost],
      ['解約', closeOrganization],
      ['交代', async (shop) => makeOperator(await joinShop(shop))],
    ];
    for (const [name, operate] of cases)
      for (const isFirst of [true, false]) {
        const shop = await openShop();
        const { id } = await addPost(shop, 'i-post', 'Q1');
        await passSecondFactor(api, shop.store.owner);
        const reader = await createReader(api);
        const save = () => importPost(shop, 'i-post', 'Q1', reader);
        await inOrder<unknown>(
          api,
          holdingPost(shop, 'i-post'),
          isFirst
            ? [() => operate(shop, id), save]
            : [save, () => operate(shop, id)],
        );
        expect([name, isFirst, await shown(shop)]).toEqual([
          name,
          isFirst,
          [['Q1', null, 'guest', 'i-post']],
        ]);
      }
  });

  it('認証の処理が下書きを登録している間に、利用者が同じ投稿を登録しても、互いに待ち合わない (番号 455)', async () => {
    const [, after] = await pair();
    await addPost(after, 'j-first', 'Q1');
    await addPost(after, 'j-second', 'Q1');
    const reader = await createReader(api);
    const results = await inOrder<{ status: number } | void>(
      api,
      holdingPost(after, 'j-second'),
      [
        () => makeOperator(after),
        () => importPost(after, 'j-second', 'Q1', reader),
        () => importPost(after, 'j-first', 'Q1', reader),
      ],
    );
    expect(results.map((result) => result && result.status)).toEqual([
      undefined,
      201,
      201,
    ]);
    expect(await shown(after)).toHaveLength(2);
  });

  it('交代の処理中に、前の運営者の閉店の申請を承認しても、新しい運営者の店舗は閉店にならない (番号 404・454)', async () => {
    for (const isFirst of [true, false]) {
      const [before, after] = await pair();
      await passSecondFactor(api, before.store.owner);
      const { data: request } = await before.store.owner.call<ChangeRequest>(
        'post',
        before.store.path('/closure-requests'),
        { kind: 'closure', closedOn: '2026-12-31', reason: null },
      );
      const decide = (input: object) => () =>
        operator.call(
          'post',
          `/v1/admin/change-requests/${request.id}/decision`,
          input,
        );
      const move = () => makeOperator(after);
      const results = await inOrder<{ status: number } | void>(
        api,
        holding(before),
        isFirst
          ? [
              decide({ decision: 'reject', rejectCode: 'other', note: null }),
              move,
            ]
          : [move, decide({ decision: 'approve', note: null })],
      );
      expect(results.find((result) => result)?.status).toBe(
        isFirst ? 204 : 409,
      );
      const [row] = await api.db.$queryRaw<{ closed_at: Date | null }[]>`
        SELECT closed_at FROM restaurants WHERE id = ${after.restaurantId}::uuid`;
      expect(row.closed_at).toBeNull();
    }
  });

  it('交代の処理中に届き、前の運営者の担当になった誤り報告も、新しい運営者が一覧を開くと、新しい運営者の担当になる (番号 453)', async () => {
    const [before, after] = await pair();
    const actor: ActorContext = {
      kind: 'operator',
      userId: operator.userId,
      role: 'admin',
    };
    // 交代の処理が確定する前に、報告が届く
    const sent = await api.get(BusinessContextService).runAs(actor, () =>
      api.get(BusinessTransaction).run(async (tx) => {
        await api
          .get(OwnershipService)
          .move(tx, after.store.storeId, { actor, userId: operator.userId });
        return visitorOf(api)<{ reportId: string }>(
          'post',
          '/v1/restaurant-reports',
          { restaurantId: before.restaurantId, field: 'closed' },
        );
      }),
    );
    expect(sent.status).toBe(201);
    const where = { id: sent.data.reportId };
    expect(
      await api.db.restaurant_reports.findUniqueOrThrow({ where }),
    ).toMatchObject({ store_id: before.store.storeId });
    const { data } = await after.store.manager.call<StoreReportList>(
      'get',
      after.store.path('/voices/reports'),
    );
    expect(data.reports).toMatchObject([
      { ...where, answer: null, status: 'pending' },
    ]);
    expect(
      await api.db.restaurant_reports.findUniqueOrThrow({ where }),
    ).toMatchObject({ store_id: after.store.storeId });
    // 受付箱も、一覧を開いた時点で替わる
    expect(await inboxOf(before, 'open')).toEqual([]);
    expect(await inboxOf(after, 'open')).toEqual(['closed']);
  });

  it('店舗マスターに無い店舗の登録の申請は、認証の前の店舗からでも承認できる (番号 417)', async () => {
    const store = await createTestStore(api);
    const sent = await store.owner.call('post', store.path('/new-restaurant'), {
      name: '新しい店舗',
      address: '東京都新宿区',
      phone: '03-1234-5678',
      latitude: 35.7,
      longitude: 139.8,
      note: null,
    });
    expect(sent.status).toBeLessThan(300);
    const { id } = await api.db.store_change_requests.findFirstOrThrow({
      where: { store_id: store.storeId, status: 'pending' },
    });
    const decided = await operator.call(
      'post',
      `/v1/admin/change-requests/${id}/decision`,
      { decision: 'approve', note: null },
    );
    expect([decided.status, decided.code]).toEqual([204, null]);
    expect(
      await api.db.stores.findUniqueOrThrow({ where: { id: store.storeId } }),
    ).toMatchObject({
      verification_status: 'verified',
      restaurant_id: expect.any(String) as string,
    });
  });

  it('認証の前の 2 店舗を同時に認証すると、後の 1 件だけが運営者になり、どちらの投稿も失われない (番号 450)', async () => {
    const [before, first] = await pair();
    const second = await joinShop(before);
    for (const [shop, name] of [
      [before, '旧鶏'],
      [first, '別鶏'],
      [second, '新鶏'],
    ] as const) {
      const dish = await newDish(shop.store, { name });
      await addPost(shop, 'two-post', dish.id);
    }
    await inOrder<unknown>(api, holding(before), [
      () => makeOperator(first),
      () => makeOperator(second),
    ]);
    expect(await shown(second)).toEqual([['Q1', '新鶏', 'added', 'two-post']]);
    for (const shop of [before, first])
      expect(await draftsOf(shop)).toEqual([['two-post', 'pending']]);
    expect(
      await api.db.stores.findMany({
        where: {
          restaurant_id: before.restaurantId,
          verification_status: 'verified',
        },
        select: { id: true },
      }),
    ).toEqual([{ id: second.store.storeId }]);
  });

  it('下書きの投稿が残る料理の種類の選択と、利用者の登録が重なっても、投稿は 1 件だけ出る (番号 456)', async () => {
    const shop = await openShop();
    const dish = await newDish(shop.store, { name: '鶏' });
    await addPost(shop, 'z-post', dish.id);
    await change(shop, dish.id, { isPublished: false, dishCategoryId: null });
    await closeAndRestore(shop);
    const reader = await createReader(api);
    const results = await inOrder<{ status: number }>(
      api,
      holdingPost(shop, 'z-post'),
      [
        () =>
          changeDish(shop.store, dish.id, {
            isPublished: true,
            dishCategoryId: 'Q2',
          }),
        () => importPost(shop, 'z-post', 'Q2', reader),
      ],
    );
    expect(results.map(({ status }) => status)).toEqual([200, 201]);
    expect(await shown(shop)).toEqual([['Q2', '鶏', 'added', 'z-post']]);
  });

  it('運営者の交代と前の運営者の再開が重なる場合は、再開しても店舗ページを公開しない (番号 451)', async () => {
    const [before, after] = await pair();
    const dish = await newDish(before.store, { name: '旧鶏' });
    await addPost(before, 'l-post', dish.id);
    expect((await closeOrganization(before)).status).toBe(204);
    await inOrder<unknown>(api, holding(before), [
      () => makeOperator(after),
      () => restore(before),
    ]);
    expect(await shown(after)).toEqual([]);
    expect(await draftsOf(before)).toEqual([['l-post', 'pending']]);
    expect(
      await api.db.restaurant_profiles.findMany({
        where: { restaurant_id: after.restaurantId, is_published: true },
        select: { owner_store_id: true },
      }),
    ).toEqual([{ owner_store_id: after.store.storeId }]);
  });
});

describe('保存できない文字', () => {
  it('U+0000 と、途中で切れた絵文字を含む投稿・料理・報告の入力は、500 ではなく 400 とする', async () => {
    const shop = await openShop();
    const { restaurantId, store } = shop;
    const dish = await newDish(store, { name: '鶏' });
    const reader = await createReader(api);
    const manager = (method: 'post' | 'patch', path: string, body: object) =>
      store.manager.call(method, store.path(path), body);
    const answers: Record<string, unknown> = {};
    for (const text of ['a\0', 'a\uD83D']) {
      const replies = {
        'restaurant-reports proposedValue': visitorOf(api)(
          'post',
          '/v1/restaurant-reports',
          { restaurantId, field: 'name', proposedValue: text },
        ),
        'dish-media/imports dishCategoryId': importPost(
          shop,
          'stored',
          text,
          reader,
        ),
        'videos dishCategoryId': manager('post', '/videos', {
          url: urlOf('stored'),
          dishCategoryId: text,
        }),
        'menu-items dishCategoryId': changeDish(store, dish.id, {
          dishCategoryId: text,
        }),
        'menu-items translations': changeDish(store, dish.id, {
          translations: { en: { name: text } },
        }),
        'news translations': manager('post', '/news', {
          id: randomUUID(),
          title: 'お知らせ',
          body: '本文',
          startsMs: Date.now(),
          endsMs: Date.now() + 86_400_000,
          translations: { en: { body: text } },
        }),
      };
      for (const [name, reply] of Object.entries(replies))
        answers[`${name} ${JSON.stringify(text)}`] = (await reply).status;
    }
    expect(answers).toEqual(
      Object.fromEntries(Object.keys(answers).map((name) => [name, 400])),
    );
  });
});

describe('運営の報告の一覧', () => {
  /** 運営の一覧にある、この店舗マスターの報告 */
  const queueOf = async ({ restaurantId }: Shop) =>
    (
      await operator.call<OpsStoreReport[]>(
        'get',
        '/v1/admin/store-reports?limit=200',
      )
    ).data
      .filter((row) => row.restaurantId === restaurantId)
      .map(({ id, reason }) => [id, reason]);

  it.each([
    ['最初の認証', false],
    ['解約した運営者からの交代', true],
  ])(
    '契約の前に届いた報告は、%sの後も、店舗が一覧を開くまで運営の一覧に残る (番号 372)',
    async (_, isTakeover) => {
      const former = await openShop(isTakeover);
      const shop = isTakeover ? await joinShop(former) : former;
      const early = await reported(shop, 'closed');
      await api.db.restaurant_reports.update({
        where: { id: early },
        data: { store_id: null },
      });
      if (isTakeover) {
        expect((await closeOrganization(former)).status).toBe(204);
        const late = await reported(shop, 'menu', '唐揚げは 800 円');
        await api.db.restaurant_reports.update({
          where: { id: late },
          data: { store_id: former.store.storeId },
        });
      }
      await makeOperator(shop);
      expect(await queueOf(shop)).toEqual([[early, 'no_store']]);
      expect(await inboxOf(shop, 'open')).toEqual(isTakeover ? ['menu'] : []);
      const reports = await reportsOf(shop);
      expect(reports).toHaveLength(isTakeover ? 2 : 1);
      expect(reports).toContainEqual(
        expect.objectContaining({ id: early, answer: null }),
      );
      expect(await queueOf(shop)).toEqual([]);
    },
  );

  it('店舗が、一覧を開かずに報告の 1 件に回答しても、契約の前に届いたほかの報告は運営の一覧に残る (番号 372・427)', async () => {
    const shop = await openShop(false);
    const [answered, other] = [
      await reported(shop, 'menu', '唐揚げは 800 円'),
      await reported(shop, 'closed'),
    ];
    await makeOperator(shop);
    expect((await answerReport(shop, answered, 'accepted')).status).toBe(200);
    expect(await queueOf(shop)).toEqual([[other, 'no_store']]);
  });

  it('解約した店舗あての未回答の報告は、回答の期限を待たずに運営の一覧に出す', async () => {
    const shop = await openShop();
    const { data: report } = await visitorOf(api)<{ reportId: string }>(
      'post',
      '/v1/restaurant-reports',
      {
        restaurantId: shop.restaurantId,
        field: 'name',
        proposedValue: '新店名',
      },
    );
    const isListed = async () =>
      (
        await operator.call<OpsStoreReport[]>(
          'get',
          '/v1/admin/store-reports?limit=200',
        )
      ).data.some((row) => row.id === report.reportId);
    expect(await isListed()).toBe(false);
    expect((await closeOrganization(shop)).status).toBe(204);
    expect(await isListed()).toBe(true);
  });
});

describe('解約した会社の再開と、店舗ページの公開の状態 (#2401)', () => {
  const setPublished = async ({ store }: Shop, isPublished: boolean) => {
    const url = store.path('/page/visibility');
    const { status } = await store.owner.call('put', url, { isPublished });
    expect(status).toBe(204);
  };
  const isPublished = async ({ store, restaurantId }: Shop) =>
    (
      await api.db.restaurant_profiles.findUniqueOrThrow({
        where: {
          restaurant_id_owner_store_id: {
            restaurant_id: restaurantId,
            owner_store_id: store.storeId,
          },
        },
      })
    ).is_published;

  it('解約の前に非公開だった店舗ページは、再開の後も非公開のままで、営業時間などの登録は戻る', async () => {
    const shop = await openShop();
    await setPublished(shop, false);
    const [hours, links] = [
      await api.db.restaurant_opening_hours.count({
        where: { restaurant_id: shop.restaurantId, source: 'owner' },
      }),
      await api.db.restaurant_links.count({
        where: { restaurant_id: shop.restaurantId, source: 'owner' },
      }),
    ];
    // 2 回繰り返しても変わらない
    for (let i = 0; i < 2; i++) {
      await closeAndRestore(shop);
      expect(await isPublished(shop)).toBe(false);
    }
    expect(
      await api.db.restaurant_opening_hours.count({
        where: { restaurant_id: shop.restaurantId, source: 'owner' },
      }),
    ).toBe(hours);
    expect(
      await api.db.restaurant_links.count({
        where: { restaurant_id: shop.restaurantId, source: 'owner' },
      }),
    ).toBe(links);
    // 再開の後は、店舗が自分で公開できる
    await setPublished(shop, true);
    expect(await isPublished(shop)).toBe(true);
  });

  it('解約の前に公開していた店舗ページは、再開の後に公開に戻る。一度非公開にして公開し直した場合も同じ', async () => {
    const shop = await openShop();
    await closeAndRestore(shop);
    expect(await isPublished(shop)).toBe(true);
    await setPublished(shop, false);
    await setPublished(shop, true);
    await closeAndRestore(shop);
    expect(await isPublished(shop)).toBe(true);
  });

  it('非公開にした後に、開始の設定の «公開する» で公開した店舗ページも、再開の後に公開に戻る', async () => {
    const shop = await openShop();
    await setPublished(shop, false);
    // 開始の設定がすべて済んだ店舗とみなす
    const ready = jest
      .spyOn(api.get(PublishChecks), 'assertReady')
      .mockResolvedValue();
    const { status } = await shop.store.owner.call(
      'post',
      shop.store.path('/setup/publish'),
    );
    ready.mockRestore();
    expect([status, await isPublished(shop)]).toEqual([204, true]);
    await closeAndRestore(shop);
    expect(await isPublished(shop)).toBe(true);
  });

  it('1 つの会社に公開と非公開の店舗があるときは、店舗ごとに解約の前の状態へ戻す', async () => {
    const [hidden, open] = [await openShop(), await openShop()];
    await api.db.stores.update({
      where: { id: open.store.storeId },
      data: { organization_id: hidden.store.organizationId },
    });
    await setPublished(hidden, false);
    await closeAndRestore(hidden);
    expect([await isPublished(hidden), await isPublished(open)]).toEqual([
      false,
      true,
    ]);
  });
});
