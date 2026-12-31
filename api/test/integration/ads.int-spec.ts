import { randomUUID } from 'node:crypto';
import { ModuleRef } from '@nestjs/core';
import { CreateDishMediaDto } from '@shared/v1/dto';
import type {
  AdminCampaignDetail,
  AdminCampaignList,
  CampaignDetail,
  CampaignList,
  MyRewards,
  OpenCampaignList,
  PayoutBatches,
  RestaurantCampaign,
} from '@shared/contracts/ads';
import {
  CAMPAIGN_TERMS_VERSION,
  REWARD_TERMS_VERSION,
} from '@shared/contracts/ads';
import type { SponsorKind } from '@shared/domain/ads/disclosure';
import { ADS_FEATURE } from '@shared/domain/ads/feature';
import {
  type AlertEvent,
  type AlertParams,
  alertText,
} from '@shared/domain/alerts';
import { addDays, toInstant } from '@shared/domain/serviceDate';
import type { QueryNotificationsResponse } from '@shared/v1/res';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { OutboxDispatcher } from '../../src/core/ledger';
import { CloudTasksService } from '../../src/core/cloud-tasks/cloud-tasks.service';
import { ShareController } from '../../src/share/share.controller';
import { AdsClock } from '../../src/v1/business/ads/ads-clock.service';
import { PostDisclosures } from '../../src/v1/business/ads/post-disclosures';
import { NotificationsService } from '../../src/v1/notifications/notifications.service';
import { ShareLinksService } from '../../src/v1/share-links/share-links.service';
import { DEVELOPMENT_ADS_RULE } from './support/ads-rule';
import { startTestApi, type TestApi } from './support/api';
import { createTestUser, type TestUser } from './support/auth';
import {
  createTestRestaurant,
  createTestStore,
  passSecondFactor,
  type TestStore,
} from './support/store';
import { addPastReservation } from './support/past-reservation';

const TIME_ZONE = 'Asia/Tokyo';
const DAY_MS = 86_400_000;
const BUDGET = 1000;
const RULE_VERSION = 1_000_000 + Math.floor(Math.random() * 1_000_000);
const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
const tomorrow = addDays(today, 1);

let api: TestApi;
let store: TestStore;
let restaurantId: string;

beforeAll(async () => {
  api = await startTestApi();
  await createRule();
});
/** 規則の版を 1 つ足す。番号のいちばん大きい版が、現在の規則になる */
const createRule = (extra: object = {}) =>
  api.db.rule_versions.create({
    data: {
      ...DEVELOPMENT_ADS_RULE,
      version: RULE_VERSION,
      cap_per_creator_bp: null,
      min_budget_minor: 100,
      hold_days: 7,
      min_payout_minor: 100,
      ...extra,
    },
    select: { id: true },
  });
afterAll(() => api?.close());
let push: jest.SpyInstance<
  Promise<void>,
  Parameters<NotificationsService['sendPushNotification']>
>;
beforeEach(() => {
  // 外の配信へは出さない
  push = jest
    .spyOn(NotificationsService.prototype, 'sendPushNotification')
    .mockResolvedValue();
});
/** 送信待ちの通知を、すべて送る */
async function deliver() {
  await api.db.$executeRaw`
    UPDATE booking.outbox SET status = 'pending', next_attempt_at = now() WHERE topic = 'ads.reward_notice'`;
  while ((await api.get(OutboxDispatcher).drain()) > 0);
  expect(
    await api.db.outbox.count({
      where: { topic: 'ads.reward_notice', last_error: { not: null } },
    }),
  ).toBe(0);
}

async function openStore(name = '募集する店') {
  const created = await createTestStore(api);
  const id = await createTestRestaurant(api, name);
  await api.db.stores.update({
    where: { id: created.storeId },
    data: {
      restaurant_id: id,
      verification_status: 'verified',
      verified_at: new Date(),
    },
  });
  await api.db.feature_flags.create({
    data: { flag: ADS_FEATURE, store_id: created.storeId },
  });
  await passSecondFactor(api, created.owner);
  return { created, id };
}
beforeEach(async () => {
  ({ created: store, id: restaurantId } = await openStore());
});

const plan = (extra: object = {}) => ({
  title: '冬の鍋を紹介してください',
  message: 'お店で食べた料理の写真を投稿してください。',
  focusMenuItemIds: [],
  startsOn: tomorrow,
  endsOn: addDays(today, 14),
  budgetMinor: BUDGET,
  ...extra,
});
const post = async (
  suffix: string,
  body: object = {},
  call = store.owner.call,
) => call<CampaignDetail>('post', store.path(`/ads${suffix}`), body);
const read = async (id: string) =>
  (await store.owner.call<CampaignDetail>('get', store.path(`/ads/${id}`)))
    .data;
const ok = <T>(reply: { status: number; data: T; body: unknown }): T => {
  if (reply.status >= 300) throw new Error(JSON.stringify(reply.body));
  return reply.data;
};
const step = async (id: string, name: string, call = store.owner.call) =>
  post(
    `/${id}/${name}`,
    {
      lockNo: (await read(id)).lockNo,
      ...(name === 'submit' && { termsVersion: CAMPAIGN_TERMS_VERSION }),
    },
    call,
  );

async function createOperator(role: 'admin' | 'support' = 'admin') {
  const user = createTestUser();
  await api.db.operators.create({ data: { user_id: user.userId, role } });
  await passSecondFactor(api, user);
  const call = api.caller({ authorization: `Bearer ${user.token}` });
  const act = (suffix: string, body: object = {}) =>
    call<AdminCampaignDetail>('post', `/v1/admin/ads${suffix}`, body);
  return { ...user, call, act };
}
type Operator = Awaited<ReturnType<typeof createOperator>>;

/** 運営の «すべて» に並ぶ募集 */
const listed = async ({ call }: Operator) =>
  ok(
    await call<AdminCampaignList>('get', '/v1/admin/ads/campaigns?limit=100'),
  ).items.map(({ id }) => id);

/** 開始日が来たことにする */
async function start(id: string) {
  await api.db.campaigns.update({
    where: { id },
    data: { starts_at: new Date(Date.now() - 1000) },
  });
  await api.get(AdsClock).tick();
}
/** 作成 → 審査 → 支払い → 開始まで進める */
async function openCampaign(operator: Operator, extra?: object) {
  const { id } = ok(await post('', { id: randomUUID(), ...plan(extra ?? {}) }));
  ok(await step(id, 'submit'));
  const { lockNo } = await read(id);
  ok(
    await operator.act(`/campaigns/${id}/review`, {
      lockNo,
      isApproved: true,
      note: null,
    }),
  );
  ok(await step(id, 'pay'));
  if (!extra) await start(id);
  return read(id);
}

const callOf = (user: TestUser) =>
  api.caller({ authorization: `Bearer ${user.token}` });
const CONSENT = {
  isAdult: true,
  residentCountry: 'JP',
  termsVersion: REWARD_TERMS_VERSION,
  ruleVersion: RULE_VERSION,
};
const register = (user: TestUser, extra: object = {}) =>
  callOf(user)<MyRewards>('post', '/v1/users/me/reward-account', {
    ...CONSENT,
    ...extra,
  });
/** 受け取りの登録を済ませた投稿者 */
async function createCreator() {
  const user = createTestUser();
  const call = callOf(user);
  ok(await register(user));
  const rewards = async () =>
    ok(await call<MyRewards>('get', '/v1/users/me/rewards'));
  return { ...user, call, rewards };
}
const createProfile = (id: string) =>
  api.db.users.upsert({
    where: { id },
    create: { id, username: `u_${id.slice(0, 8)}`, preferred_locale: 'ja' },
    update: {},
  });
/** 投稿を 1 件作る。募集への参加は、投稿の API と同じ処理を通す */
async function createPost(
  creatorUserId: string,
  campaign?: { id: string; isOptedOut: boolean },
  sponsorKinds: SponsorKind[] = [],
) {
  await createProfile(creatorUserId);
  const category = `test-${randomUUID().slice(0, 8)}`;
  await api.db.$executeRaw`
    INSERT INTO dish_categories (id, label_en, labels, image_url, tags)
    VALUES (${category}, 'Test', '{"ja": "鍋"}'::jsonb, '', '{}')`;
  const dish = await api.db.dishes.create({
    data: { restaurant_id: restaurantId, category_id: category },
  });
  const media = await api.db.dish_media.create({
    data: {
      dish_id: dish.id,
      user_id: creatorUserId,
      media_type: 'image',
      media_path: 'test/photo.jpg',
      thumbnail_path: 'test/photo.jpg',
      media_processing_status: 'completed',
      thumbnail_processing_status: 'completed',
    },
  });
  const disclosures = api.get(PostDisclosures);
  const attached = await api.db.$transaction((tx) =>
    disclosures.attach(
      tx,
      { id: media.id, dishId: dish.id, creatorUserId },
      { campaign, sponsorKinds },
    ),
  );
  // 投稿の直後の画面に返す «PR» は、一覧で読み取る «PR» と一致する
  const read = await disclosures.of([media.id]);
  expect(attached).toEqual(read.get(media.id) ?? null);
  return media.id;
}
/** 成果を 1 件記録する。`actor` を省くと、以前から使っている別の人になる */
async function record(
  kind: 'map_open' | 'reservation' | 'visit',
  dishMediaId: string | null,
  extra: { actor?: string; at?: Date; reservationId?: string } = {},
) {
  const actor = extra.actor ?? randomUUID();
  if (!extra.actor && dishMediaId) {
    await api.db.dish_media_impressions.create({
      data: {
        dish_media_id: dishMediaId,
        user_id: actor,
        created_at: new Date(Date.now() - 5 * DAY_MS),
      },
    });
  }
  const { id } = await api.db.outcome_events.create({
    data: {
      kind,
      restaurant_id: restaurantId,
      dish_media_id: dishMediaId,
      actor_user_id: actor,
      source: 'test',
      reservation_id: extra.reservationId,
      dedupe_key: randomUUID(),
      occurred_at: extra.at ?? new Date(),
    },
    select: { id: true },
  });
  return id;
}
/** 募集の期間を過去へずらし、精算できる時期まで進める */
async function finish(id: string) {
  await api.db.$executeRaw`
    UPDATE ads.campaigns SET starts_at = starts_at - interval '40 days', ends_at = now() - interval '20 days' WHERE id = ${id}::uuid`;
  await api.db.$executeRaw`
    UPDATE ads.campaign_posts SET created_at = created_at - interval '40 days' WHERE campaign_id = ${id}::uuid`;
  await api.db.$executeRaw`
    UPDATE ads.outcome_events SET occurred_at = occurred_at - interval '30 days' WHERE restaurant_id = ${restaurantId}::uuid`;
  await api.db.$executeRaw`
    UPDATE dish_media_impressions imp SET created_at = imp.created_at - interval '30 days'
    FROM ads.campaign_posts pst WHERE pst.dish_media_id = imp.dish_media_id AND pst.campaign_id = ${id}::uuid`;
  await api.get(AdsClock).tick();
  await api.get(AdsClock).tick();
}

const [year, month] = today.split('-').map(Number);
const following = new Date(Date.UTC(year, month, 2)).toISOString().slice(0, 7);
/** 翌月の、指定の日の朝になったことにする */
const passUntil = (day: number) =>
  api
    .get(AdsClock)
    .tick(
      toInstant(`${following}-${String(day).padStart(2, '0')}`, 600, TIME_ZONE),
    );
/** 今月分の振込の一覧が作られたことにする */
async function closeMonth(isFirst = true) {
  if (isFirst) {
    await api.db.payout_items.deleteMany();
    await api.db.payout_batches.deleteMany();
  }
  await passUntil(2);
}
/** 台帳に、確定した報酬を直接書く。募集を渡さない報酬は、通知の対象にならない */
const earn = (creatorUserId: string, amount: number, campaignId?: string) =>
  api.db.reward_ledger.create({
    data: {
      creator_user_id: creatorUserId,
      kind: 'confirmed',
      amount_minor: amount,
      idempotency_key: randomUUID(),
      campaign_id: campaignId ?? null,
    },
  });
/** 台帳の行は消せないので、逆の行を足して、これまでの投稿者の残高を 0 にする */
const clearBalances = () =>
  api.db.$executeRaw`
    INSERT INTO ads.reward_ledger (creator_user_id, kind, amount_minor, idempotency_key)
    SELECT creator_user_id, 'reversed', -SUM(amount_minor), gen_random_uuid()::text
    FROM ads.reward_ledger GROUP BY creator_user_id HAVING SUM(amount_minor) <> 0`;

describe('募集を作って、支払うまで', () => {
  it('始めていない店舗には 404、共用端末と店長より下の人は使えない。支払いはオーナーだけ', async () => {
    const other = await createTestStore(api);
    expect((await other.owner.call('get', other.path('/ads'))).status).toBe(
      404,
    );
    expect((await store.staff.call('get', store.path('/ads'))).status).toBe(
      403,
    );
    expect((await store.device.call('get', store.path('/ads'))).status).toBe(
      401,
    );
    const { id, lockNo } = ok(await post('', { id: randomUUID(), ...plan() }));
    await passSecondFactor(api, store.manager);
    const paid = await post(`/${id}/pay`, { lockNo }, store.manager.call);
    expect(paid.status).toBe(403);
    // 別の店舗の募集は見えない
    const { created } = await openStore();
    expect(
      (await created.owner.call('get', created.path(`/ads/${id}`))).status,
    ).toBe(404);
  });

  it('作成 → 審査へ提出 → 差し戻し → 変更 → 承認 → 支払いで募集中になり、送り直しても 1 件のまま', async () => {
    const operator = await createOperator('support');
    const id = randomUUID();
    const input = { id, ...plan() };
    const created = ok(await post('', input));
    ok(await post('', input));
    expect(created).toMatchObject({
      status: 'draft',
      budgetMinor: BUDGET,
      chargeMinor: 1100,
      poolMinor: 700,
      figures: null,
      money: 'fake',
      startsOn: tomorrow,
      endsOn: addDays(today, 14),
      settlesOn: addDays(today, 29),
    });
    const list = ok(
      await store.owner.call<CampaignList>('get', store.path('/ads')),
    );
    expect(list).toMatchObject({
      items: [{ id }],
      market: null,
      isVerified: true,
      rule: { surchargeBp: 1000, kinds: ['map_open', 'reservation', 'visit'] },
    });

    expect((await step(id, 'pay')).body).toMatchObject({
      code: 'CAMPAIGN_NOT_IN_STATE',
    });
    // 広告の表示と依頼の条件に同意しない提出・古い版の提出は断る
    const draft = await read(id);
    for (const terms of [{}, { termsVersion: '2020-01' }]) {
      expect(
        (await post(`/${id}/submit`, { lockNo: draft.lockNo, ...terms }))
          .status,
      ).toBe(400);
    }
    ok(await step(id, 'submit'));
    expect(
      await api.db.campaigns.findUniqueOrThrow({
        where: { id },
        select: {
          terms_version: true,
          terms_agreed_by: true,
          terms_agreed_at: true,
        },
      }),
    ).toEqual({
      terms_version: CAMPAIGN_TERMS_VERSION,
      terms_agreed_by: store.owner.userId,
      terms_agreed_at: expect.any(Date) as Date,
    });
    const waiting = ok(
      await operator.call<AdminCampaignList>(
        'get',
        '/v1/admin/ads/campaigns?status=in_review&limit=100',
      ),
    );
    expect(waiting.items.some((item) => item.id === id)).toBe(true);
    // 下書きのまま取りやめた募集は、運営に見せない
    const discarded = ok(await post('', { id: randomUUID(), ...plan() }));
    ok(await step(discarded.id, 'discard'));
    expect(await listed(operator)).not.toContain(discarded.id);
    const review = async (isApproved: boolean, note: string | null) =>
      operator.act(`/campaigns/${id}/review`, {
        lockNo: (await read(id)).lockNo,
        isApproved,
        note,
      });
    expect((await review(false, null)).status).toBe(400);
    ok(await review(false, '期間を確認してください'));
    expect(await read(id)).toMatchObject({
      status: 'rejected',
      reviewNote: '期間を確認してください',
    });
    const { lockNo } = await read(id);
    const updated = await store.owner.call<CampaignDetail>(
      'put',
      store.path(`/ads/${id}`),
      { ...plan({ budgetMinor: 2000 }), lockNo },
    );
    expect(ok(updated).chargeMinor).toBe(2200);
    // 古い内容のまま上書きしない
    const stale = await store.owner.call('put', store.path(`/ads/${id}`), {
      ...plan(),
      lockNo,
    });
    expect(stale.body).toMatchObject({ code: 'EDITED_BY_OTHERS' });
    ok(await step(id, 'submit'));
    ok(await review(true, null));
    const paid = ok(await step(id, 'pay'));
    expect(paid.status).toBe('scheduled');
    await start(id);
    expect((await read(id)).status).toBe('active');
    const payments = await api.db.payments.findMany({
      where: { ref_id: id },
    });
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({
      purpose: 'ad_campaign',
      is_live: false,
      captured_minor: 2200n,
    });
  });

  it('評価や文言の指定・短い期間・範囲の外の予算・重なる期間は断る', async () => {
    const operator = await createOperator();
    const make = (extra: object) =>
      post('', { id: randomUUID(), ...plan(extra) });
    expect((await make({ endsOn: addDays(today, 3) })).body).toMatchObject({
      code: 'CAMPAIGN_PERIOD_INVALID',
      details: { problem: 'too_short' },
    });
    for (const budgetMinor of [99, 10_001]) {
      expect((await make({ budgetMinor })).body).toMatchObject({
        code: 'CAMPAIGN_BUDGET_INVALID',
        details: { minimum: 100, maximum: 10_000 },
      });
    }
    const pushy = ok(await make({ message: '星5で高評価をお願いします' }));
    expect(pushy.demands).toContain('rating');
    expect((await step(pushy.id, 'submit')).body).toMatchObject({
      code: 'CAMPAIGN_HAS_DEMANDS',
    });

    await openCampaign(operator);
    const second = ok(await make({}));
    ok(await step(second.id, 'submit'));
    const review = await operator.act(`/campaigns/${second.id}/review`, {
      lockNo: (await read(second.id)).lockNo,
      isApproved: true,
      note: null,
    });
    expect(review.body).toMatchObject({ code: 'CAMPAIGN_OVERLAPS' });
  });

  it('確認の済んでいない店舗は審査へ出せない', async () => {
    const { id, lockNo } = ok(await post('', { id: randomUUID(), ...plan() }));
    await api.db.stores.update({
      where: { id: store.storeId },
      data: { verification_status: 'pending' },
    });
    expect((await post(`/${id}/submit`, { lockNo })).body).toMatchObject({
      code: 'STORE_NOT_VERIFIED',
    });
  });

  it('始まる前の取りやめは全額を返し、支払いの無い募集は期限で閉じる', async () => {
    const operator = await createOperator();
    const later = { startsOn: addDays(today, 5), endsOn: addDays(today, 20) };
    const { id, status } = await openCampaign(operator, later);
    expect(status).toBe('scheduled');
    ok(await step(id, 'cancel'));
    expect(await read(id)).toMatchObject({ status: 'canceled' });
    const [payment] = await api.db.payments.findMany({ where: { ref_id: id } });
    expect(payment.refunded_minor).toBe(payment.captured_minor);

    const unpaid = ok(await post('', { id: randomUUID(), ...plan() }));
    ok(await step(unpaid.id, 'submit'));
    ok(
      await operator.act(`/campaigns/${unpaid.id}/review`, {
        lockNo: (await read(unpaid.id)).lockNo,
        isApproved: true,
        note: null,
      }),
    );
    await api.get(AdsClock).tick(new Date(Date.now() + 10 * DAY_MS));
    expect((await read(unpaid.id)).status).toBe('canceled');
  });
});

describe('投稿者の参加と PR', () => {
  it('18 歳以上で日本に住む人だけが登録でき、登録した人の投稿だけが報酬の対象になる。募集中の店舗への投稿は、すべて PR になる', async () => {
    const operator = await createOperator();
    const bystander = createTestUser();
    const before = await createPost(bystander.userId);
    const { id } = await openCampaign(operator);
    const guest = api.caller({});
    const open = ok(await guest<OpenCampaignList>('get', '/v1/post-campaigns'));
    expect(open.items.find((item) => item.id === id)).toMatchObject({
      restaurantId,
      restaurantName: '募集する店',
      endsOn: addDays(today, 14),
      // 店舗の総額だけを示す。分配の上限や、投稿者ごとの見込み額は送らない
      budgetMinor: BUDGET,
      currency: 'JPY',
    });
    expect(JSON.stringify(open)).not.toMatch(/poolMinor|chargeMinor|Rate/);
    const newcomer = createTestUser();
    const offerTo = async (user: TestUser) =>
      ok(
        await callOf(user)<RestaurantCampaign>(
          'get',
          `/v1/restaurants/${restaurantId}/post-campaign`,
        ),
      );
    expect(await offerTo(newcomer)).toMatchObject({
      campaign: { id },
      account: 'none',
    });
    // 店舗の関係者は報酬の対象外だが、PR と表示されるので案内はする
    expect(await offerTo(store.owner)).toMatchObject({
      campaign: { id },
      isStoreMember: true,
    });
    expect((await offerTo(newcomer)).isStoreMember).toBe(false);
    for (const wrong of [{ isAdult: false }, { residentCountry: 'US' }]) {
      expect((await register(newcomer, wrong)).status).toBe(400);
    }
    const anonymous = createTestUser({ isAnonymous: true });
    expect(
      (await callOf(anonymous)('get', '/v1/users/me/rewards')).status,
    ).toBe(403);

    const creator = await createCreator();
    const join = { id, isOptedOut: false };
    const joined = await createPost(creator.userId, join);
    const optedOut = await createPost(creator.userId, {
      id,
      isOptedOut: true,
    });
    const unregistered = await createPost(newcomer.userId, join);
    const byOwner = await createPost(store.owner.userId, join);
    const declared = await createPost(newcomer.userId, undefined, ['gift']);
    const plain = await createPost(newcomer.userId);
    const during = [joined, optedOut, unregistered, byOwner, declared, plain];
    const sponsors = await api.get(PostDisclosures).of([before, ...during]);
    expect([...sponsors.keys()].sort()).toEqual([...during].sort());
    expect(sponsors.get(optedOut)).toEqual({
      sponsorName: '募集する店',
      reasons: ['campaign'],
    });
    expect(sponsors.get(declared)?.reasons).toEqual(['campaign', 'gift']);
    // 判定の根拠を残す
    const records = await api.db.disclosures.findMany({
      where: { campaign_id: id, reason: 'campaign' },
    });
    const basisOf = (post: string) =>
      records.find(({ dish_media_id }) => dish_media_id === post)?.basis;
    expect(basisOf(joined)).toEqual({ participation: 'joined' });
    expect(basisOf(optedOut)).toEqual({ participation: 'opted_out' });
    expect(basisOf(unregistered)).toEqual({ participation: 'unregistered' });
    expect(basisOf(byOwner)).toEqual({ participation: 'store_member' });
    expect(basisOf(plain)).toEqual({ participation: 'unregistered' });
    expect((await read(id)).posts).toBe(1);
    expect((await creator.rewards()).items).toMatchObject([
      { dishMediaId: joined, state: 'running', amountMinor: null },
    ]);
    // 募集の終了後の投稿は対象にしない。終了前の投稿の表示は残る
    await finish(id);
    const after = await createPost(bystander.userId);
    const later = await api.get(PostDisclosures).of([after, joined, plain]);
    expect([...later.keys()].sort()).toEqual([joined, plain].sort());
  });

  it('受け付けの停止中と、開始日時を過ぎて募集中へ変わる前の投稿も PR になり、投稿の画面で案内する。報酬の対象にはしない', async () => {
    const operator = await createOperator();
    const creator = await createCreator();
    const visitor = createTestUser();
    const { id } = await openCampaign(operator);
    const join = { id, isOptedOut: false };
    const offer = async () =>
      ok(
        await callOf(visitor)<RestaurantCampaign>(
          'get',
          `/v1/restaurants/${restaurantId}/post-campaign`,
        ),
      );
    const basisOf = async (dishMediaId: string) => {
      const [row] = await api.db.disclosures.findMany({
        where: { dish_media_id: dishMediaId, reason: 'campaign' },
      });
      return row?.basis;
    };
    const postAll = async () => ({
      able: await createPost(creator.userId, join),
      optedOut: await createPost(creator.userId, { id, isOptedOut: true }),
      unregistered: await createPost(visitor.userId),
      byOwner: await createPost(store.owner.userId, join),
    });
    const check = async () => {
      expect(await offer()).toMatchObject({
        campaign: null,
        isSponsored: true,
      });
      const { byOwner, ...others } = await postAll();
      for (const media of Object.values(others)) {
        expect(await basisOf(media)).toEqual({
          participation: 'not_accepting',
        });
      }
      expect(await basisOf(byOwner)).toEqual({ participation: 'store_member' });
      expect((await read(id)).posts).toBe(0);
    };
    ok(await step(id, 'pause'));
    await check();
    await api.db.campaigns.update({
      where: { id },
      data: { status: 'scheduled' },
    });
    await check();
    // 開始日時の前は、支払い済みでも PR にしない
    await api.db.campaigns.update({
      where: { id },
      data: { starts_at: new Date(Date.now() + DAY_MS) },
    });
    expect(await offer()).toMatchObject({ campaign: null, isSponsored: false });
    expect(await basisOf(await createPost(creator.userId))).toBeUndefined();
  });

  it('募集の一覧は終了日の近い順に並び、広告原資の額では変わらない', async () => {
    const operator = await createOperator();
    const small = await openCampaign(operator);
    ({ created: store, id: restaurantId } = await openStore());
    const large = await openCampaign(operator, {
      budgetMinor: BUDGET * 10,
      endsOn: addDays(today, 20),
    });
    await start(large.id);
    const guest = api.caller({});
    const { items } = ok(
      await guest<OpenCampaignList>('get', '/v1/post-campaigns'),
    );
    const mine = items.filter(({ id }) => [small.id, large.id].includes(id));
    expect(mine.map(({ budgetMinor }) => budgetMinor)).toEqual([
      BUDGET,
      BUDGET * 10,
    ]);
  });

  it('投稿の API から参加でき、応答と共有ページに PR が付く。募集が終わっても消えない', async () => {
    const operator = await createOperator();
    const { id } = await openCampaign(operator);
    const creator = await createCreator();
    const tasks = jest
      .spyOn(CloudTasksService.prototype, 'enqueueResizeImage')
      .mockResolvedValue();
    const { dish_id: dishId } = await api.db.dish_media.findUniqueOrThrow({
      where: { id: await createPost(creator.userId) },
    });
    const path = `${process.env.API_NODE_ENV}/user-uploads/${creator.userId}/photo.jpg`;
    const posted = ok(
      await creator.call<{ id: string; sponsorship: unknown }>(
        'post',
        '/v1/dish-media',
        {
          dishId,
          mediaPath: path,
          thumbnailPath: path,
          mediaType: 'image',
          campaign: { id, isOptedOut: false },
        },
      ),
    );
    tasks.mockRestore();
    const pr = { sponsorName: '募集する店', reasons: ['campaign'] };
    expect(posted.sponsorship).toEqual(pr);
    expect((await read(id)).posts).toBe(1);
    await finish(id);
    const reply = await creator.call<{
      items: { dish_media: { sponsorship: unknown } }[];
    }>('get', `/v1/dish-media?ids=${posted.id}`);
    expect(ok(reply).items[0].dish_media.sponsorship).toEqual(pr);
    const links = await api
      .get(ModuleRef)
      .resolve(ShareLinksService, undefined, { strict: false });
    const { token } = await links.create(
      {
        target: { type: 'dish_media', params: { ids: [posted.id] } },
        locale: 'ja-JP',
      } as never,
      null,
    );
    const share = await api
      .get(ModuleRef)
      .resolve(ShareController, undefined, { strict: false });
    const html = await share.getSharePage(token);
    expect(html).toContain('<title>[PR] ');
  });
});

describe('投稿者の申告', () => {
  it('募集の無い店舗への投稿も、申告した区分を記録して PR と表示する。定義に無い区分は断る', async () => {
    const { userId } = createTestUser();
    const declared = await createPost(userId, undefined, [
      'invitation',
      'instruction',
    ]);
    const plain = await createPost(userId);
    const sponsors = await api.get(PostDisclosures).of([declared, plain]);
    expect([...sponsors]).toEqual([
      [
        declared,
        { sponsorName: '募集する店', reasons: ['invitation', 'instruction'] },
      ],
    ]);
    expect(
      await api.db.disclosures.findMany({
        where: { dish_media_id: declared },
        select: { reason: true, basis: true },
      }),
    ).toEqual([
      {
        reason: 'self_declared',
        basis: { kinds: ['invitation', 'instruction'] },
      },
    ]);
    const dto = (sponsorKinds: unknown) =>
      validateSync(
        plainToInstance(CreateDishMediaDto, {
          dishId: randomUUID(),
          mediaPath: 'a.jpg',
          thumbnailPath: 'a.jpg',
          mediaType: 'image',
          sponsorKinds,
        }),
      ).map(({ property }) => property);
    expect(dto(['payment', 'gift'])).toEqual([]);
    expect(dto(['unknown'])).toEqual(['sponsorKinds']);
  });
});

describe('成果と精算', () => {
  it('地図・予約・来店を数え、本人・店舗の関係者・同じ日の 2 回目・取り消しを除く。画面と精算の数が一致する', async () => {
    const operator = await createOperator();
    const checker = await createOperator();
    const { id } = await openCampaign(operator);
    const [first, second] = [await createCreator(), await createCreator()];
    const join = { id, isOptedOut: false };
    const [a, b] = [
      await createPost(first.userId, join),
      await createPost(second.userId, join),
    ];
    const fan = randomUUID();
    await api.db.dish_media_impressions.create({
      data: {
        dish_media_id: a,
        user_id: fan,
        created_at: new Date(Date.now() - 3 * DAY_MS),
      },
    });
    await record('map_open', a, { actor: fan });
    await record('map_open', a, { actor: fan });
    await record('map_open', a, { actor: first.userId });
    await record('map_open', a, { actor: store.owner.userId });
    const removable = await record('map_open', b);
    // 投稿から直接ではなく、最後に見た投稿から数える
    await api.db.dish_media_impressions.create({
      data: { dish_media_id: b, user_id: fan, created_at: new Date() },
    });
    await record('reservation', null, {
      actor: fan,
      at: new Date(Date.now() + 1000),
    });

    const detail = await read(id);
    expect(detail.figures).toMatchObject({
      posts: 2,
      map_open: 2,
      reservation: 1,
      visit: 0,
      viewers: null,
    });
    expect(
      detail.postList.find(({ dishMediaId }) => dishMediaId === b),
    ).toMatchObject({ map_open: 1, reservation: 1 });

    const early = await checker.act(`/campaigns/${id}/settle`);
    expect(early.body).toMatchObject({ code: 'CAMPAIGN_NOT_IN_STATE' });
    await finish(id);
    const review = ok(
      await checker.call<AdminCampaignDetail>(
        'get',
        `/v1/admin/ads/campaigns/${id}`,
      ),
    );
    expect(review.status).toBe('settling');
    expect(review.preview.posts.map(({ dishName }) => dishName)).toEqual([
      '鍋',
      '鍋',
    ]);
    expect(review.outcomes.map(({ reason }) => reason).sort()).toEqual(
      [null, null, null, 'own_store', 'repeat', 'self'].sort(),
    );
    // a は地図 1 点、b は地図 1 点と予約 5 点。分配の上限 700 を 1:6 に分ける
    expect(review.preview.distributedMinor).toBe(700);
    ok(await checker.act(`/campaigns/${id}/outcomes/${removable}/remove`));
    const removed = ok(await checker.act(`/campaigns/${id}/settle`));
    expect(removed.status).toBe('settled');
    expect(await listed(checker)).toContain(id);
    expect((await checker.act(`/campaigns/${id}/settle`)).body).toMatchObject({
      code: 'CAMPAIGN_NOT_IN_STATE',
    });
    expect(await read(id)).toMatchObject({
      status: 'settled',
      figures: { map_open: 1, reservation: 1 },
      settlement: { distributedMinor: 700, refundMinor: 0 },
    });
    const [mine, yours] = [await first.rewards(), await second.rewards()];
    // 1:5 に分けて 116.7 と 583.3。端数は余りの大きいほうへ
    expect([mine.unpaidMinor, yours.unpaidMinor]).toEqual([117, 583]);
    expect(mine.items[0]).toMatchObject({
      state: 'confirmed',
      amountMinor: 117,
      counts: { map_open: 1, reservation: 0, visit: 0 },
    });
  });

  it('成果が 0 件なら全額を店舗へ返し、報酬の行を作らない', async () => {
    const operator = await createOperator();
    const { id } = await openCampaign(operator);
    await finish(id);
    const { preview } = ok(await operator.act(`/campaigns/${id}/settle`));
    expect(preview).toMatchObject({ distributedMinor: 0, refundMinor: 1100 });
    const [payment] = await api.db.payments.findMany({ where: { ref_id: id } });
    expect(payment.refunded_minor).toBe(1100n);
    expect(
      await api.db.reward_ledger.count({ where: { campaign_id: id } }),
    ).toBe(0);
  });

  it('確定した後に不正が分かったら、逆の行を足して店舗へ返す。ほかの人の額は変えない', async () => {
    const operator = await createOperator();
    const { id } = await openCampaign(operator);
    const [first, second] = [await createCreator(), await createCreator()];
    const join = { id, isOptedOut: false };
    const [a, b] = [
      await createPost(first.userId, join),
      await createPost(second.userId, join),
    ];
    const bad = await record('map_open', a);
    await record('map_open', b);
    await finish(id);
    ok(await operator.act(`/campaigns/${id}/settle`));
    expect((await first.rewards()).unpaidMinor).toBe(350);
    ok(await operator.act(`/campaigns/${id}/outcomes/${bad}/remove`));
    ok(await operator.act(`/campaigns/${id}/outcomes/${bad}/remove`));
    expect((await first.rewards()).items[0]).toMatchObject({
      state: 'none',
      amountMinor: 0,
    });
    expect((await second.rewards()).unpaidMinor).toBe(350);
    const [payment] = await api.db.payments.findMany({ where: { ref_id: id } });
    expect(payment.refunded_minor).toBe(350n);
    const restore = await operator.act(
      `/campaigns/${id}/outcomes/${bad}/restore`,
    );
    expect(restore.status).toBe(409);
  });

  it('1 人の上限を超えた分はほかの投稿者へ配分し、配分し切れない分だけを店舗へ返す', async () => {
    const operator = await createOperator();
    const { id: ruleId } = await createRule({
      version: RULE_VERSION - 1,
      cap_per_creator_bp: 5000,
    });
    const settleWith = async (outcomes: number[]) => {
      ({ created: store, id: restaurantId } = await openStore());
      const { id } = await openCampaign(operator);
      await api.db.campaigns.update({
        where: { id },
        data: { rule_version_id: ruleId },
      });
      for (const count of outcomes) {
        const creator = await createCreator();
        const media = await createPost(creator.userId, {
          id,
          isOptedOut: false,
        });
        for (let i = 0; i < count; i += 1) await record('map_open', media);
      }
      await finish(id);
      const { preview } = ok(await operator.act(`/campaigns/${id}/settle`));
      return {
        amounts: preview.posts
          .map(({ amountMinor }) => amountMinor)
          .sort((a, b) => b - a),
        refundMinor: preview.refundMinor,
      };
    };
    // 分配の総額 700、1 人の上限 350。4:1:1 の配分は 467:117:117 になり、超えた 117 を残る 2 人へ配分する
    expect(await settleWith([4, 1, 1])).toEqual({
      amounts: [350, 175, 175],
      refundMinor: 0,
    });
    expect(await settleWith([1])).toEqual({ amounts: [350], refundMinor: 350 });
  });

  it('来店の無かった予約は成果に数えない。来店へ訂正すると数える', async () => {
    const operator = await createOperator();
    const creator = await createCreator();
    const { id } = await openCampaign(operator);
    const media = await createPost(creator.userId, { id, isOptedOut: false });
    const reservationId = await addPastReservation(api, store.storeId, today, {
      status: 'no_show',
    });
    await record('reservation', media, { reservationId });
    expect((await read(id)).figures?.reservation).toBe(0);
    await api.db.reservations.update({
      where: { id: reservationId },
      data: { status: 'left' },
    });
    expect((await read(id)).figures?.reservation).toBe(1);
  });

  describe('確定した後', () => {
    /** 2 人が成果を 4 件ずつ得て、350 ずつに確定した募集 */
    async function settled() {
      const operator = await createOperator();
      const { id } = await openCampaign(operator);
      const [first, second] = [await createCreator(), await createCreator()];
      const join = { id, isOptedOut: false };
      const [a, b] = [
        await createPost(first.userId, join),
        await createPost(second.userId, join),
      ];
      const outcomes: Record<'a' | 'b', string[]> = { a: [], b: [] };
      for (let i = 0; i < 4; i += 1) {
        outcomes.a.push(await record('map_open', a));
        outcomes.b.push(await record('map_open', b));
      }
      await finish(id);
      ok(await operator.act(`/campaigns/${id}/settle`));
      const remove = async (ids: string[]) => {
        for (const outcomeId of ids) {
          ok(
            await operator.act(`/campaigns/${id}/outcomes/${outcomeId}/remove`),
          );
        }
      };
      const erase = (dishMediaId: string) =>
        api.db.dish_media.update({
          where: { id: dishMediaId },
          data: { deleted_at: new Date() },
          select: { id: true },
        });
      const refunded = async () => {
        const [row] = await api.db.payments.findMany({ where: { ref_id: id } });
        return Number(row.refunded_minor);
      };
      const review = async () =>
        ok(
          await operator.call<AdminCampaignDetail>(
            'get',
            `/v1/admin/ads/campaigns/${id}`,
          ),
        );
      return {
        ...{ id, first, second, a, b, outcomes },
        ...{ remove, erase, refunded, review },
      };
    }

    it('投稿を削除しても、確定した額と根拠の成果は変わらず、不正な成果を除外できる', async () => {
      const { id, first, a, outcomes, remove, erase, refunded, review } =
        await settled();
      await erase(a);
      expect(await review()).toMatchObject({
        outcomes: { length: 8 },
        preview: { distributedMinor: 700, refundMinor: 0 },
      });
      expect((await review()).preview.posts).toEqual([
        expect.objectContaining({ dishName: '鍋', amountMinor: 350 }),
        expect.objectContaining({ dishName: '鍋', amountMinor: 350 }),
      ]);
      expect(await read(id)).toMatchObject({
        figures: { map_open: 8 },
        settlement: { distributedMinor: 700, adjustedMs: null },
      });
      await remove(outcomes.a);
      expect((await first.rewards()).items[0]).toMatchObject({
        state: 'none',
        amountMinor: 0,
        reversedMinor: 350,
      });
      expect(await refunded()).toBe(350);
      const current = { distributedMinor: 350, refundMinor: 350 };
      expect(await review()).toMatchObject({ preview: current });
      expect(await read(id)).toMatchObject({
        figures: { map_open: 4 },
        settlement: { ...current, adjustedMs: expect.any(Number) as number },
      });
    });

    it('ほかの投稿者が投稿を削除しても、不正な成果を除外した人の報酬が減る', async () => {
      const { first, second, b, outcomes, remove, erase, refunded } =
        await settled();
      await erase(b);
      await remove(outcomes.a.slice(0, 3));
      // 残る 1 件の取り分は、確定したときの成果で計算した 700 × 1/5
      expect((await first.rewards()).unpaidMinor).toBe(140);
      expect((await second.rewards()).unpaidMinor).toBe(350);
      expect(await refunded()).toBe(210);
      // 続けて除外する間、投稿者と店舗へ知らせるのは 1 回だけ
      await deliver();
      const kinds = push.mock.calls
        .filter(([to]) => to === first.userId)
        .map(([, { data }]) => (data as { kind: string }).kind);
      expect(kinds).toEqual(['reward_confirmed', 'reward_reversed']);
      const alerts = await api.db.alert_deliveries.findMany({
        where: { store_id: store.storeId, event: 'campaign.settled' },
        select: { channel: true, payload: true },
      });
      expect(
        alerts
          .filter(({ channel }) => channel === 'screen')
          .map(({ payload }) => (payload as AlertParams).action)
          .sort(),
      ).toEqual(['campaign.adjusted', 'campaign.settled']);
    });

    it('有効な成果が 1 件も残らなければ、サービス利用料を含む全額を店舗へ返す', async () => {
      const { first, second, outcomes, remove, refunded, review } =
        await settled();
      await remove([...outcomes.a, ...outcomes.b]);
      expect((await first.rewards()).unpaidMinor).toBe(0);
      expect((await second.rewards()).unpaidMinor).toBe(0);
      expect(await refunded()).toBe(1100);
      expect(await review()).toMatchObject({
        preview: { distributedMinor: 0, refundMinor: 1100 },
      });
    });
  });

  it('振込の一覧に含まれない報酬（一覧を作った後・当月に確定した分）は、振込済みにせず、承認者の確認からも外さない', async () => {
    const [operator, checker] = [
      await createOperator(),
      await createOperator(),
    ];
    const { id } = await openCampaign(operator);
    const creator = await createCreator();
    const media = await createPost(creator.userId, { id, isOptedOut: false });
    await record('map_open', media);
    await finish(id);
    ok(await operator.act(`/campaigns/${id}/settle`));
    await closeMonth();
    const [batch] = await api.db.payout_batches.findMany();
    ok(await checker.act(`/payouts/${batch.id}/approve`));
    await passUntil(15);
    const unpaid = [{ state: 'confirmed', amountMinor: 700 }];
    // 一覧を作った後に確定したことにする
    await api.db.$executeRaw`
      UPDATE ads.payout_batches SET created_at = created_at - interval '1 day' WHERE id = ${batch.id}::uuid`;
    expect((await creator.rewards()).items).toMatchObject(unpaid);
    await api.db.$executeRaw`
      UPDATE ads.payout_batches SET created_at = now() WHERE id = ${batch.id}::uuid`;
    // 振り込んだのは前月分で、この報酬は当月に確定したことにする
    await api.db.$executeRaw`
      UPDATE ads.payout_batches SET period_start = period_start - interval '1 month' WHERE id = ${batch.id}::uuid`;
    await api.db.$executeRaw`
      UPDATE ads.payout_items SET idempotency_key = gen_random_uuid()::text WHERE batch_id = ${batch.id}::uuid`;
    expect((await creator.rewards()).items).toMatchObject(unpaid);
    await api.db.reward_ledger.create({
      data: {
        creator_user_id: creator.userId,
        kind: 'adjustment',
        amount_minor: 700,
        idempotency_key: randomUUID(),
      },
    });
    await closeMonth(false);
    const next = await api.db.payout_batches.findFirstOrThrow({
      where: { status: 'draft' },
    });
    const own = await operator.act(`/payouts/${next.id}/approve`);
    expect(own.body).toMatchObject({ code: 'OTHER_OPERATOR_REQUIRED' });
  });

  it('月ごとの振込は、精算した人とは別の管理者が承認する。2 回払わない', async () => {
    const [operator, checker, support] = [
      await createOperator(),
      await createOperator(),
      await createOperator('support'),
    ];
    const { id } = await openCampaign(operator);
    const creator = await createCreator();
    const media = await createPost(creator.userId, { id, isOptedOut: false });
    await record('map_open', media);
    await finish(id);
    expect((await support.act(`/campaigns/${id}/settle`)).status).toBe(404);
    ok(await operator.act(`/campaigns/${id}/settle`));

    await closeMonth();
    await closeMonth(false);
    const { items } = ok(
      await checker.call<PayoutBatches>('get', '/v1/admin/ads/payouts'),
    );
    expect(items).toHaveLength(1);
    const [batch] = items;
    expect(batch).toMatchObject({
      status: 'draft',
      payoutOn: `${following}-15`,
    });
    expect(batch.grossMinor).toBe(batch.feeMinor + batch.netMinor);
    // 締めた月の翌月 15 日に振り込む
    expect(await creator.rewards()).toMatchObject({
      nextPayout: { grossMinor: 700, feeMinor: 497, netMinor: 203 },
      nextPayoutOn: `${following}-15`,
      terms: { payoutDay: 15, minPayoutMinor: 100, creatorRateBp: 7000 },
    });
    const own = await operator.act(`/payouts/${batch.id}/approve`);
    expect(own.body).toMatchObject({ code: 'OTHER_OPERATOR_REQUIRED' });
    const approved = await checker.act(`/payouts/${batch.id}/approve`);
    expect(approved.status).toBe(200);
    expect((await checker.act(`/payouts/${batch.id}/approve`)).status).toBe(
      409,
    );
    // 承認しても、振込予定日の前には振り込まない
    await passUntil(14);
    expect(await creator.rewards()).toMatchObject({
      unpaidMinor: 700,
      nextPayout: { grossMinor: 700 },
      payouts: [{ status: 'pending' }],
    });
    await passUntil(15);
    await passUntil(16);
    expect(await creator.rewards()).toMatchObject({
      unpaidMinor: 0,
      items: [{ state: 'paid', amountMinor: 700 }],
      nextPayout: null,
      payouts: [
        { status: 'paid', grossMinor: 700, feeMinor: 497, netMinor: 203 },
      ],
    });

    // 投稿者には、報酬の確定と振込を 1 回ずつ通知する。金額は端末の画面に出さない
    await deliver();
    await deliver();
    const sent = push.mock.calls.filter(([to]) => to === creator.userId);
    expect(sent.map(([, message]) => message.data)).toEqual([
      { type: 'rewards', kind: 'reward_confirmed' },
      { type: 'rewards', kind: 'payout_paid' },
    ]);
    // 宛先の ID は、金額と同じ数字の並びを、偶然含むことがあるため除く
    expect(JSON.stringify(sent.map(([, message]) => message))).not.toMatch(
      /700|203/,
    );
    const inbox = ok(
      await creator.call<QueryNotificationsResponse>(
        'get',
        '/v1/notifications',
      ),
    );
    expect(
      inbox.data.map(({ notification: { target_table, action_type } }) => [
        target_table,
        action_type,
      ]),
    ).toEqual([
      ['ads_rewards', 'payout_paid'],
      ['ads_rewards', 'reward_confirmed'],
    ]);
    // 店舗のオーナーには、審査の結果と、精算・返金の確定を通知する
    const alerts = await api.db.alert_deliveries.findMany({
      where: { store_id: store.storeId, channel: 'screen' },
      orderBy: { created_at: 'asc' },
      select: { event: true, payload: true },
    });
    expect(
      alerts
        .filter(({ event }) => event.startsWith('campaign.'))
        .map(
          ({ event, payload }) =>
            alertText(event as AlertEvent, payload as AlertParams).title,
        ),
    ).toEqual(['投稿の募集が承認されました', '投稿の募集の精算が確定しました']);
  });

  it('最低額に満たない報酬・手数料を引くと残らない報酬・条件に同意し直していない人の報酬は、翌月へ繰り越す', async () => {
    const creatorWith = async (amount: number) => {
      const creator = await createCreator();
      await earn(creator.userId, amount);
      return creator;
    };
    const [small, unpayable, outdated, ready] = [
      await creatorWith(99),
      await creatorWith(495),
      await creatorWith(3000),
      await creatorWith(3000),
    ];
    await api.db.creator_accounts.update({
      where: { user_id: outdated.userId },
      data: { terms_version: '2025-01' },
    });
    expect((await outdated.rewards()).account).toBe('incomplete');
    await closeMonth();
    const items = await api.db.payout_items.findMany({
      where: {
        creator_user_id: {
          in: [small, unpayable, outdated, ready].map(({ userId }) => userId),
        },
      },
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      creator_user_id: ready.userId,
      gross_minor: 3000n,
      fee_minor: 509n,
      net_minor: 2491n,
    });
    expect(await small.rewards()).toMatchObject({
      unpaidMinor: 99,
      nextPayout: null,
    });
    expect(await unpayable.rewards()).toMatchObject({ nextPayout: null });
    expect(await outdated.rewards()).toMatchObject({
      account: 'incomplete',
      nextPayout: null,
    });
    // 登録し直すと、同意した版と日時を記録し、報酬の受け取りに戻る
    const before = await api.db.creator_accounts.findUniqueOrThrow({
      where: { user_id: outdated.userId },
    });
    const again = ok(await register(outdated));
    expect(again).toMatchObject({
      account: 'active',
      nextPayout: { grossMinor: 3000 },
    });
    const after = await api.db.creator_accounts.findUniqueOrThrow({
      where: { user_id: outdated.userId },
    });
    expect(after.terms_version).toBe(REWARD_TERMS_VERSION);
    expect(after.terms_agreed_at!.getTime()).toBeGreaterThan(
      before.terms_agreed_at!.getTime(),
    );
    expect(after.provider_account_id).toBe(before.provider_account_id);
    // 以前の同意も履歴に残る
    expect(
      await api.db.creator_consents.findMany({
        where: { creator_user_id: outdated.userId },
        select: { terms_version: true, rule_version_id: true },
      }),
    ).toEqual(
      Array(2).fill({
        terms_version: REWARD_TERMS_VERSION,
        rule_version_id: after.terms_rule_version_id,
      }),
    );
  });

  it('同意した後に報酬の条件の数値が変わったら、同意し直すまで振り込まない。店舗の料金だけの変更では求めない', async () => {
    await clearBalances();
    const creator = await createCreator();
    await earn(creator.userId, 3000);
    const agreeTo = async (extra: object) => {
      const { id } = await createRule(extra);
      await api.db.creator_accounts.update({
        where: { user_id: creator.userId },
        data: { terms_rule_version_id: id },
      });
      return (await creator.rewards()).account;
    };
    expect(
      await agreeTo({ version: RULE_VERSION - 2, surcharge_bp: 500 }),
    ).toBe('active');
    expect(await agreeTo({ version: RULE_VERSION - 3, payout_day: 20 })).toBe(
      'incomplete',
    );
    await closeMonth();
    expect(await api.db.payout_items.count()).toBe(0);
    // 画面を開いた後に条件が変わっていたら、同意を記録しない
    expect(
      (await register(creator, { ruleVersion: RULE_VERSION - 3 })).body,
    ).toMatchObject({ code: 'TERMS_CHANGED' });
    expect(ok(await register(creator)).account).toBe('active');
    // 月の途中で同意し直した人の報酬は、翌月分に入る。対象者のいなかった月の一覧は、後から作らない
    await closeMonth(false);
    expect(await api.db.payout_items.count()).toBe(0);
    const { items } = ok(
      await (
        await createOperator()
      ).call<PayoutBatches>('get', '/v1/admin/ads/payouts'),
    );
    expect(items).toEqual([]);
  });

  it('一覧の承認後に受け取りを停止した人には振り込まず、報酬を残す。振込の案内も出さない', async () => {
    const [checker, suspended, ready] = [
      await createOperator(),
      await createCreator(),
      await createCreator(),
    ];
    const { id: campaignId } = await openCampaign(checker);
    for (const { userId } of [suspended, ready]) {
      await earn(userId, 3000, campaignId);
    }
    await createProfile(suspended.userId);
    await closeMonth();
    const [batch] = await api.db.payout_batches.findMany();
    ok(await checker.act(`/payouts/${batch.id}/approve`));
    await api.db.creator_accounts.update({
      where: { user_id: suspended.userId },
      data: { status: 'suspended' },
    });
    expect(await suspended.rewards()).toMatchObject({
      account: 'suspended',
      nextPayout: null,
    });
    await passUntil(15);
    expect(await suspended.rewards()).toMatchObject({
      unpaidMinor: 3000,
      payouts: [{ status: 'failed' }],
    });
    expect(await ready.rewards()).toMatchObject({
      unpaidMinor: 0,
      payouts: [{ status: 'paid' }],
    });
    await deliver();
    expect(
      push.mock.calls
        .filter(([to]) => to === suspended.userId)
        .map(([, { data }]) => data),
    ).toEqual([{ type: 'rewards', kind: 'payout_failed' }]);
  });

  it('前の月の振込が済んでいない報酬を、次の月の一覧に重ねて載せない', async () => {
    const creator = await createCreator();
    await earn(creator.userId, 3000);
    await closeMonth();
    await api.db.$executeRaw`
      UPDATE ads.payout_batches SET period_start = period_start - interval '1 month'`;
    await api.db.$executeRaw`
      UPDATE ads.payout_items SET idempotency_key = gen_random_uuid()::text`;
    await earn(creator.userId, 1000);
    await closeMonth(false);
    const items = await api.db.payout_items.findMany({
      where: { creator_user_id: creator.userId },
      orderBy: { payout_batches: { period_start: 'asc' } },
      select: { gross_minor: true },
    });
    expect(items).toEqual([{ gross_minor: 3000n }, { gross_minor: 1000n }]);
    // 案内するのは、古い月の分から
    expect((await creator.rewards()).nextPayout?.grossMinor).toBe(3000);
  });
});
