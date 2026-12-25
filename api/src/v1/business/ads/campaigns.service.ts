import { Injectable } from '@nestjs/common';
import type {
  CampaignDetail,
  CampaignFigures,
  CampaignInput,
  CampaignList,
  CampaignPost,
} from '@shared/contracts/ads';
import {
  type CampaignAction,
  campaignActions,
  type CampaignStatus,
  demandsIn,
  MAX_BUDGET_RATIO,
  MIN_CAMPAIGN_DAYS,
  periodProblem,
} from '@shared/domain/ads/campaign';
import {
  chargeOf,
  type CountedOutcome,
  poolOf,
  type RewardKind,
} from '@shared/domain/ads/rewards';
import { MIN_VIEWERS } from '@shared/domain/analytics';
import type {
  campaigns,
  Prisma,
  rule_versions,
} from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
  unavailable,
  unprocessable,
} from '../../../core/business';
import { StorageService } from '../../../core/storage/storage.service';
import { buildDishMediaThumbnailUrl } from '../../dish-media/dish-media-thumbnail';
import { personOf } from '../media/photos.service';
import { AdsMoney } from './ads-money';
import { readOutcomes } from './campaign-outcomes';
import {
  COUNT_POSTS,
  dateOf,
  readFocusItems,
  readPostMedia,
  readRule,
  settlesAt,
  toCampaignRule,
  toRange,
  toRewardRule,
  toSummary,
} from './campaign-rows';
import { readSettledAmounts } from './settlements.service';

const DAY_MS = 86_400_000;
/** 相場を出すために必要な店舗数。少ないと、どの店舗の予算か分かる */
const MIN_MARKET_STORES = 5;
const MARKET_KM = 3;
const MARKET_DAYS = 180;
const MAX_POSTS = 100;
const MAX_MENU_ITEMS = 1000;

type Campaign = campaigns & { rule_versions: rule_versions };
type Step = {
  action: CampaignAction;
  lockNo: number;
  to: CampaignStatus;
  audit: string;
};

/** #2197 店舗が «投稿の募集» を作り、審査へ出し、支払い、結果を見る */
@Injectable()
export class CampaignsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
    private readonly money: AdsMoney,
    private readonly storage: StorageService,
  ) {}

  async list(store: StoreContext): Promise<CampaignList> {
    const { db } = this.transaction;
    const [rows, rule, market, menuItems] = await Promise.all([
      db.campaigns.findMany({
        where: { store_id: store.storeId },
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        include: COUNT_POSTS,
      }),
      readRule(db),
      this.market(db, store),
      db.restaurant_menu_items.findMany({
        where: {
          deleted_at: null,
          restaurant_menus: {
            is: {
              owner_store_id: store.storeId,
              is_published: true,
              deleted_at: null,
            },
          },
        },
        orderBy: [
          { restaurant_menus: { sort_order: 'asc' } },
          { sort_order: 'asc' },
          { id: 'asc' },
        ],
        take: MAX_MENU_ITEMS,
        select: {
          id: true,
          name: true,
          restaurant_menus: { select: { name: true } },
        },
      }),
    ]);
    return {
      items: rows.map((row) => toSummary(row, store.timezone)),
      rule: rule && toCampaignRule(rule),
      money: this.money.mode,
      isVerified: store.isVerified && store.restaurantId !== null,
      market,
      menuItems: menuItems.map(({ id, name, restaurant_menus: menu }) => ({
        id,
        name,
        menuName: menu.name,
      })),
      today: dateOf(new Date(), store.timezone),
      currency: CURRENCY,
    };
  }

  async create(
    store: StoreContext,
    { id, ...input }: CampaignInput & { id: string },
    actor: ActorContext,
  ): Promise<CampaignDetail> {
    const { restaurantId } = store;
    if (!restaurantId) throw conflict('STORE_NOT_VERIFIED');
    await this.transaction.run(async (tx) => {
      const rule = await readRule(tx);
      if (!rule) throw unavailable('NOT_CONFIGURED', 'no ad rule');
      const { count } = await tx.campaigns.createMany({
        data: {
          id,
          store_id: store.storeId,
          restaurant_id: restaurantId,
          rule_version_id: rule.id,
          currency: CURRENCY,
          created_by: personOf(actor),
          ...(await this.columnsOf(tx, store, input, rule)),
        },
        skipDuplicates: true,
      });
      // 送り直し。1 回目で作れている
      if (count === 0) return;
      await this.record(tx, store, 'campaign.created', id);
    });
    return this.read(store, id);
  }

  async update(
    store: StoreContext,
    id: string,
    { lockNo, ...input }: CampaignInput & { lockNo: number },
  ): Promise<CampaignDetail> {
    await this.transaction.run(async (tx) => {
      const row = await this.lock(tx, store.storeId, id);
      assertStep(row, 'edit', lockNo);
      // 下書きの間に規則が変わっていたら、新しい規則で計算し直す
      const rule = (await readRule(tx)) ?? row.rule_versions;
      await tx.campaigns.update({
        where: { id },
        data: {
          ...(await this.columnsOf(tx, store, input, rule)),
          rule_version_id: rule.id,
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
        select: { id: true },
      });
      await this.record(tx, store, 'campaign.updated', id);
    });
    return this.read(store, id);
  }

  /** 審査へ出す。広告の表示と依頼の条件への同意を、提出のたびに記録する */
  async submit(
    store: StoreContext,
    id: string,
    { lockNo, termsVersion }: { lockNo: number; termsVersion: string },
    actor: ActorContext,
  ) {
    return this.step(store, id, {
      action: 'submit',
      lockNo,
      to: 'in_review',
      audit: 'campaign.submitted',
      check: (row) => {
        const problem = periodProblem(
          this.periodOf(row, store.timezone),
          dateOf(new Date(), store.timezone),
        );
        if (problem) {
          throw unprocessable('CAMPAIGN_PERIOD_INVALID', undefined, {
            problem,
          });
        }
        const demands = demandsIn(`${row.title}\n${row.message ?? ''}`);
        if (demands.length > 0) {
          throw unprocessable('CAMPAIGN_HAS_DEMANDS', undefined, { demands });
        }
      },
      // 差し戻しの後の再提出で、列の値は上書きされる。以前の同意は履歴に残す
      detail: { termsVersion },
      data: {
        terms_version: termsVersion,
        terms_agreed_by: personOf(actor),
        terms_agreed_at: new Date(),
      },
    });
  }

  withdraw(store: StoreContext, id: string, lockNo: number) {
    return this.step(store, id, {
      action: 'withdraw',
      lockNo,
      to: 'draft',
      audit: 'campaign.withdrawn',
    });
  }

  /** 支払う前の取り下げ。お金は動かない */
  discard(store: StoreContext, id: string, lockNo: number) {
    return this.step(store, id, {
      action: 'discard',
      lockNo,
      to: 'canceled',
      audit: 'campaign.canceled',
    });
  }

  pause(store: StoreContext, id: string, lockNo: number) {
    return this.step(store, id, {
      action: 'pause',
      lockNo,
      to: 'paused',
      audit: 'campaign.paused',
    });
  }

  resume(store: StoreContext, id: string, lockNo: number) {
    return this.step(store, id, {
      action: 'resume',
      lockNo,
      to: 'active',
      audit: 'campaign.resumed',
    });
  }

  /** 広告費を支払う。開始日を過ぎてからの支払いは、支払った時点から始める */
  async pay(store: StoreContext, id: string, lockNo: number) {
    this.money.assertOpen();
    await this.transaction.run(async (tx) => {
      const row = await this.lock(tx, store.storeId, id);
      assertStep(row, 'pay', lockNo);
      const now = new Date();
      if (row.ends_at.getTime() - now.getTime() < MIN_CAMPAIGN_DAYS * DAY_MS) {
        throw conflict('CAMPAIGN_PERIOD_PASSED');
      }
      await this.money.charge(tx, {
        storeId: store.storeId,
        campaignId: id,
        amountMinor: Number(row.charge_minor),
        currency: row.currency,
      });
      const isStarted = row.starts_at <= now;
      await tx.campaigns.update({
        where: { id },
        data: {
          status: isStarted ? 'active' : 'scheduled',
          ...(isStarted && { starts_at: now }),
          updated_at: now,
          lock_no: { increment: 1 },
        },
        select: { id: true },
      });
      await this.record(tx, store, 'campaign.paid', id);
    });
    return this.read(store, id);
  }

  /**
   * 支払った後の取りやめ。始まる前なら全額を返す。始まった後は «その時点で終了» にして、
   * それまでの成果を精算する（投稿者へ約束した報酬を、取りやめで消さない）。
   */
  async cancel(
    store: StoreContext,
    id: string,
    lockNo: number,
    actor: ActorContext,
  ) {
    await this.transaction.run(async (tx) => {
      const row = await this.lock(tx, store.storeId, id);
      assertStep(row, 'cancel', lockNo);
      const now = new Date();
      const isBefore = row.status === 'scheduled';
      if (isBefore) {
        await this.money.refund(tx, {
          storeId: store.storeId,
          campaignId: id,
          amountMinor: Number(row.charge_minor),
          key: `cancel:${id}`,
          requestedBy: personOf(actor),
        });
      }
      await tx.campaigns.update({
        where: { id },
        data: {
          status: isBefore ? 'canceled' : 'ended',
          ...(!isBefore && { ends_at: now }),
          updated_at: now,
          lock_no: { increment: 1 },
        },
        select: { id: true },
      });
      await this.record(
        tx,
        store,
        isBefore ? 'campaign.canceled' : 'campaign.ended',
        id,
      );
    });
    return this.read(store, id);
  }

  async read(store: StoreContext, id: string): Promise<CampaignDetail> {
    const { db } = this.transaction;
    const row = await db.campaigns.findFirst({
      where: { id, store_id: store.storeId },
      include: { rule_versions: true, settlements: true, ...COUNT_POSTS },
    });
    if (!row) throw notFound('NOT_FOUND');
    const rule = row.rule_versions;
    const hasStarted =
      row.starts_at <= new Date() && HAS_RESULT.has(row.status);
    const outcomes = hasStarted
      ? ((await readOutcomes(db, [id])).get(id) ?? [])
      : [];
    const [focusItems, postList, figures] = await Promise.all([
      readFocusItems(db, row.focus_menu_item_ids),
      hasStarted ? this.posts(db, id, outcomes) : [],
      hasStarted
        ? this.figures(db, row, row._count.campaign_posts, outcomes)
        : null,
    ]);
    const { settlements: settled } = row;
    const amounts = settled && (await readSettledAmounts(db, id));
    return {
      ...toSummary(row, store.timezone),
      message: row.message,
      focusItems,
      rule: toCampaignRule(rule),
      money: this.money.mode,
      poolMinor: poolOf(Number(row.budget_minor), toRewardRule(rule)),
      reviewNote: row.review_note,
      demands: demandsIn(`${row.title}\n${row.message ?? ''}`),
      figures,
      postList,
      settlement:
        amounts && settled.confirmed_at
          ? {
              distributedMinor: amounts.distributedMinor,
              refundMinor: amounts.refundMinor,
              confirmedMs: settled.confirmed_at.getTime(),
              adjustedMs: amounts.adjustedMs,
            }
          : null,
      settlesOn: dateOf(settlesAt(row, rule), store.timezone),
      today: dateOf(new Date(), store.timezone),
    };
  }

  // ---- 内側 ----

  private async step(
    store: StoreContext,
    id: string,
    {
      check,
      data,
      detail,
      ...step
    }: Step & {
      check?: (row: Campaign) => void;
      detail?: Record<string, string>;
      data?: Prisma.campaignsUncheckedUpdateInput;
    },
  ): Promise<CampaignDetail> {
    await this.transaction.run(async (tx) => {
      const row = await this.lock(tx, store.storeId, id);
      assertStep(row, step.action, step.lockNo);
      check?.(row);
      await tx.campaigns.update({
        where: { id },
        data: {
          ...data,
          status: step.to,
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
        select: { id: true },
      });
      await this.record(tx, store, step.audit, id, detail);
    });
    return this.read(store, id);
  }

  private async lock(tx: Tx, storeId: string, id: string): Promise<Campaign> {
    await tx.$queryRaw`
      SELECT 1 FROM ads.campaigns cam WHERE cam.id = ${id}::uuid AND cam.store_id = ${storeId}::uuid FOR UPDATE`;
    const row = await tx.campaigns.findFirst({
      where: { id, store_id: storeId },
      include: { rule_versions: true },
    });
    if (!row) throw notFound('NOT_FOUND');
    return row;
  }

  private periodOf(row: campaigns, timeZone: string) {
    const { startsOn, endsOn } = toSummary(
      { ...row, _count: { campaign_posts: 0 } },
      timeZone,
    );
    return { startsOn, endsOn };
  }

  private async columnsOf(
    tx: Tx,
    store: StoreContext,
    input: CampaignInput,
    rule: rule_versions,
  ) {
    const { startsOn, endsOn, budgetMinor, focusMenuItemIds } = input;
    const problem = periodProblem(
      { startsOn, endsOn },
      dateOf(new Date(), store.timezone),
    );
    if (problem) {
      throw unprocessable('CAMPAIGN_PERIOD_INVALID', undefined, { problem });
    }
    const minimum = Math.max(1, Number(rule.min_budget_minor));
    const maximum =
      rule.min_budget_minor > 0n ? minimum * MAX_BUDGET_RATIO : Infinity;
    if (budgetMinor < minimum || budgetMinor > maximum) {
      throw unprocessable('CAMPAIGN_BUDGET_INVALID', undefined, {
        minimum,
        ...(Number.isFinite(maximum) && { maximum }),
      });
    }
    if (focusMenuItemIds.length > 0) {
      const count = await tx.restaurant_menu_items.count({
        where: {
          id: { in: focusMenuItemIds },
          deleted_at: null,
          restaurant_menus: {
            is: { owner_store_id: store.storeId, deleted_at: null },
          },
        },
      });
      if (count !== focusMenuItemIds.length) throw notFound('NOT_FOUND');
    }
    return {
      title: input.title,
      message: input.message,
      focus_menu_item_ids: focusMenuItemIds,
      budget_minor: budgetMinor,
      charge_minor: chargeOf(budgetMinor, toRewardRule(rule)),
      ...toRange({ startsOn, endsOn }, store.timezone),
    };
  }

  private async market(db: Tx, store: StoreContext) {
    if (!store.restaurantId) return null;
    const [row] = await db.$queryRaw<
      { medianMinor: number | null; stores: number }[]
    >`
      SELECT percentile_disc(0.5) WITHIN GROUP (ORDER BY near.budget)::double precision AS "medianMinor",
        count(*)::int AS stores
      FROM (
        SELECT DISTINCT ON (cam.store_id) cam.budget_minor AS budget
        FROM restaurants own
        JOIN restaurants oth ON oth.id <> own.id AND ST_DWithin(oth.location, own.location, ${MARKET_KM * 1000})
        JOIN ads.campaigns cam ON cam.restaurant_id = oth.id AND cam.currency = ${CURRENCY}
        WHERE own.id = ${store.restaurantId}::uuid
          AND cam.status IN ('scheduled', 'active', 'paused', 'ended', 'settling', 'settled')
          AND cam.starts_at > now() - make_interval(days => ${MARKET_DAYS}::int)
        ORDER BY cam.store_id, cam.starts_at DESC
      ) near`;
    return row.stores < MIN_MARKET_STORES || row.medianMinor === null
      ? null
      : { medianMinor: row.medianMinor, stores: row.stores };
  }

  private async posts(
    db: Tx,
    campaignId: string,
    outcomes: readonly CountedOutcome[],
  ): Promise<CampaignPost[]> {
    const rows = await db.campaign_posts.findMany({
      where: {
        campaign_id: campaignId,
        is_opted_out: false,
        dish_media: { deleted_at: null },
      },
      orderBy: { created_at: 'desc' },
      take: MAX_POSTS,
      select: { dish_media_id: true, created_at: true },
    });
    const posts = await readPostMedia(
      db,
      rows.map(({ dish_media_id }) => dish_media_id),
    );
    return rows.flatMap(({ dish_media_id: id, created_at }) => {
      const post = posts.get(id);
      if (!post) return [];
      return [
        {
          dishMediaId: id,
          dishName: post.dishName,
          createdMs: created_at.getTime(),
          thumbnailUrl: buildDishMediaThumbnailUrl(this.storage, post.media),
          ...countKinds(outcomes.filter(({ postId }) => postId === id)),
        },
      ];
    });
  }

  private async figures(
    db: Tx,
    { id, starts_at, ends_at }: campaigns,
    posts: number,
    outcomes: readonly CountedOutcome[],
  ): Promise<CampaignFigures> {
    const [row] = await db.$queryRaw<
      { impressions: number; viewers: number; saves: number }[]
    >`
      WITH post AS (
        SELECT pst.dish_media_id FROM ads.campaign_posts pst JOIN dish_media med ON med.id = pst.dish_media_id
        WHERE pst.campaign_id = ${id}::uuid AND NOT pst.is_opted_out AND med.deleted_at IS NULL
      ), staff AS (
        SELECT mem.user_id FROM ads.campaigns cam JOIN business.stores sto ON sto.id = cam.store_id
        JOIN business.members mem ON mem.organization_id = sto.organization_id AND mem.status = 'active'
        WHERE cam.id = ${id}::uuid
      )
      SELECT count(*)::int AS impressions, count(DISTINCT imp.user_id)::int AS viewers,
        (SELECT count(*)::int FROM reactions rea JOIN post ON rea.target_id = post.dish_media_id::text
          WHERE rea.target_type = 'dish_media' AND rea.action_type = 'save' AND rea.created_at < ${ends_at}
            AND rea.user_id NOT IN (SELECT user_id FROM staff)) AS saves
      FROM post JOIN dish_media_impressions imp ON imp.dish_media_id = post.dish_media_id
      WHERE imp.created_at >= ${starts_at} AND imp.created_at < ${ends_at}
        AND imp.user_id NOT IN (SELECT user_id FROM staff)`;
    const isHidden = row.viewers > 0 && row.viewers < MIN_VIEWERS;
    return {
      posts,
      impressions: isHidden ? null : row.impressions,
      viewers: isHidden ? null : row.viewers,
      saves: row.saves,
      ...countKinds(outcomes),
    };
  }

  private record(
    tx: Tx,
    store: StoreContext,
    action: string,
    id: string,
    detail?: Record<string, string>,
  ) {
    return this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: 'campaign',
      targetId: id,
      ...(detail && { detail }),
    });
  }
}

/** 店舗の通貨。ほかの国の店舗を受け入れるときは、店舗の設定から読む */
const CURRENCY = 'JPY';
/** 結果を見せる状態。取りやめた募集は、始まっていないので結果が無い */
const HAS_RESULT = new Set<string>([
  'active',
  'paused',
  'ended',
  'settling',
  'settled',
]);

export function countKinds(
  outcomes: readonly CountedOutcome[],
): Record<RewardKind, number> {
  const counts = { map_open: 0, reservation: 0, visit: 0 };
  for (const { kind, reason } of outcomes) if (!reason) counts[kind] += 1;
  return counts;
}

function assertStep(
  row: campaigns,
  action: CampaignAction,
  lockNo: number,
): void {
  if (row.lock_no !== lockNo) throw conflict('EDITED_BY_OTHERS');
  if (!campaignActions(row.status as CampaignStatus).includes(action)) {
    throw conflict('CAMPAIGN_NOT_IN_STATE');
  }
}
