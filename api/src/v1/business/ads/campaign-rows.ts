import type {
  CampaignRule,
  CampaignSummary,
  RewardTerms,
} from '@shared/contracts/ads';
import type { CampaignStatus } from '@shared/domain/ads/campaign';
import { PAYOUT_TIME_ZONE, type PayoutRule } from '@shared/domain/ads/payout';
import {
  parseWeights,
  REWARD_KINDS,
  type RewardRule,
} from '@shared/domain/ads/rewards';
import { addDays, toInstant, toServiceTime } from '@shared/domain/serviceDate';
import {
  type campaigns,
  Prisma,
  type rule_versions,
} from '../../../../../shared/prisma/client';
import type { Tx } from '../../../core/business';

const DAY_MS = 86_400_000;
/** 募集の日付は、営業日ではなく暦の日で数える（広告の期間を «29 時まで» とは書かない） */
const MIDNIGHT = 24;

export const toCampaignRule = (row: rule_versions): CampaignRule => {
  const weights = parseWeights(row.weights);
  return {
    version: row.version,
    creatorRateBp: row.creator_rate_bp,
    surchargeBp: row.surcharge_bp,
    capPerCreatorBp: row.cap_per_creator_bp,
    minBudgetMinor: Number(row.min_budget_minor),
    attributionDays: row.attribution_days,
    kinds: REWARD_KINDS.filter((kind) => weights[kind] > 0),
  };
};
export const toRewardRule = (row: rule_versions): RewardRule => ({
  creatorRateBp: row.creator_rate_bp,
  surchargeBp: row.surcharge_bp,
  weights: parseWeights(row.weights),
  capPerOutcomeMinor:
    row.cap_per_outcome_minor === null
      ? null
      : Number(row.cap_per_outcome_minor),
  capPerCreatorBp: row.cap_per_creator_bp,
});
export const toPayoutRule = (row: rule_versions): PayoutRule => ({
  payoutDay: row.payout_day,
  minPayoutMinor: Number(row.min_payout_minor),
  payoutFeeFixedMinor: Number(row.payout_fee_fixed_minor),
  payoutFeeRateBp: row.payout_fee_rate_bp,
});
/** 投稿者に示す報酬の条件 */
export const toRewardTerms = (row: rule_versions): RewardTerms => ({
  ...toPayoutRule(row),
  ruleVersion: row.version,
  creatorRateBp: row.creator_rate_bp,
  capPerCreatorBp: row.cap_per_creator_bp,
  weights: parseWeights(row.weights),
});
/**
 * 確定した報酬が、振込済みの一覧に含まれるか（SQL の条件）。
 *
 * 【設計】一覧は、対象の月の末日までに確定した分だけで作る。振込日と確定日の前後では判定しない。
 * 月初から振込日までに確定した当月分も、前月分の振込より «前» の日付になる。
 */
export const isCoveredByPayout = (reward: {
  creatorUserId: Prisma.Sql;
  confirmedAt: Prisma.Sql;
}): Prisma.Sql => Prisma.sql`EXISTS (
  SELECT 1 FROM ads.payout_items paid JOIN ads.payout_batches month ON month.id = paid.batch_id
  WHERE paid.creator_user_id = ${reward.creatorUserId} AND paid.status = 'paid'
    AND ${reward.confirmedAt} < LEAST(month.created_at,
      (month.period_start + interval '1 month') AT TIME ZONE ${PAYOUT_TIME_ZONE}))`;
/**
 * いま投稿すると «PR» と表示する募集（SQL の条件。`cam` は ads.campaigns）。
 *
 * 【設計】参加の受け付け（active）より広い。受け付けの停止中（paused）も、開始日時を過ぎて定時処理を待つ間（scheduled）も、
 * 店舗が広告費を支払った期間の投稿であることは変わらない。投稿の画面の案内と «PR» の表示で、同じ条件を使う。
 */
export const IS_SPONSORED_NOW = Prisma.sql`(cam.status IN ('scheduled', 'active', 'paused') AND now() >= cam.starts_at AND now() < cam.ends_at)`;
/** いま有効な、いちばん新しい規則。登録されていなければ募集を作れない */
export const readRule = (db: Tx) =>
  db.rule_versions.findFirst({
    where: { valid_from: { lte: new Date() } },
    orderBy: { version: 'desc' },
  });

export const toRange = (
  { startsOn, endsOn }: { startsOn: string; endsOn: string },
  timeZone: string,
) => ({
  starts_at: toInstant(startsOn, 0, timeZone),
  ends_at: toInstant(addDays(endsOn, 1), 0, timeZone),
});
export const dateOf = (at: Date, timeZone: string) =>
  toServiceTime(at, timeZone, MIDNIGHT).serviceDate;
export const lastDateOf = (endsAt: Date, timeZone: string) =>
  dateOf(new Date(endsAt.getTime() - 1), timeZone);

/** 精算できるようになる瞬間。来店を待つ日数と、確認の日数の長いほう */
export const settlesAt = (
  campaign: Pick<campaigns, 'ends_at'>,
  rule: Pick<rule_versions, 'attribution_days' | 'hold_days'>,
) =>
  new Date(
    campaign.ends_at.getTime() +
      Math.max(rule.attribution_days, rule.hold_days) * DAY_MS,
  );

export const toSummary = (
  row: campaigns & { _count: { campaign_posts: number } },
  timeZone: string,
): CampaignSummary => ({
  id: row.id,
  title: row.title,
  status: row.status as CampaignStatus,
  startsOn: dateOf(row.starts_at, timeZone),
  endsOn: lastDateOf(row.ends_at, timeZone),
  budgetMinor: Number(row.budget_minor),
  chargeMinor: Number(row.charge_minor),
  currency: row.currency,
  posts: row._count.campaign_posts,
  lockNo: row.lock_no,
});
/** 店舗と運営に見せる投稿の数。報酬を受け取らないと選んだ投稿は、対象に入らない */
export const COUNT_POSTS = {
  _count: {
    select: {
      campaign_posts: {
        where: { is_opted_out: false, dish_media: { deleted_at: null } },
      },
    },
  },
} as const;

/**
 * 投稿の写真と、画面で投稿を見分けるための料理の名前。
 * 削除した投稿は、確定した報酬の内訳のように名前だけが必要な場合（`isDeletedIncluded`）に限り含める。
 */
export async function readPostMedia(
  db: Tx,
  ids: readonly string[],
  { isDeletedIncluded = false } = {},
) {
  const rows = await db.dish_media.findMany({
    where: {
      id: { in: [...ids] },
      ...(!isDeletedIncluded && { deleted_at: null }),
    },
    include: { dishes: { include: { dish_categories: true } } },
  });
  return new Map(
    rows.map((media) => {
      const { labels, label_en } = media.dishes.dish_categories;
      const dishName = (labels as Record<string, string> | null)?.ja;
      return [media.id, { media, dishName: dishName ?? label_en }];
    }),
  );
}

export async function readFocusItems(
  db: Tx,
  ids: readonly string[],
): Promise<{ id: string; name: string }[]> {
  if (ids.length === 0) return [];
  const rows = await db.restaurant_menu_items.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, name: true },
  });
  return ids.flatMap((id) => rows.filter((row) => row.id === id));
}
