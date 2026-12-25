import { Injectable } from '@nestjs/common';
import {
  type CountedOutcome,
  settle,
  type Settlement,
} from '@shared/domain/ads/rewards';
import type {
  campaigns,
  rule_versions,
} from '../../../../../shared/prisma/client';
import { conflict, notFound, type Tx } from '../../../core/business';
import { AdsMoney } from './ads-money';
import { readOutcomes, readSettledOutcomes } from './campaign-outcomes';
import { toRewardRule } from './campaign-rows';
import { RewardNoticesService } from './reward-notices.service';

/** 1 件ずつの除外で、通知が何通も続くことを防ぐ間隔 */
const NOTICE_INTERVAL_MS = 3_600_000;
export type SettledCampaign = campaigns & { rule_versions: rule_versions };

/** 確定した精算の、現在の額。確定した後に成果を除外すると、取り消した報酬と追加の返金の分だけ変わる */
export async function readSettledAmounts(db: Tx, campaignId: string) {
  const [lines, refunds] = await Promise.all([
    db.reward_ledger.findMany({
      where: {
        campaign_id: campaignId,
        kind: { in: ['confirmed', 'reversed'] },
      },
      select: { dish_media_id: true, amount_minor: true },
    }),
    db.refunds.findMany({
      where: { payments: { idempotency_key: `ad:${campaignId}` } },
      select: { amount_minor: true, idempotency_key: true, created_at: true },
    }),
  ]);
  const byPost = new Map<string, number>();
  for (const { dish_media_id: postId, amount_minor } of lines) {
    if (!postId) continue;
    byPost.set(postId, (byPost.get(postId) ?? 0) + Number(amount_minor));
  }
  const adjusted = refunds
    .filter(({ idempotency_key }) => idempotency_key.startsWith('reverse:'))
    .map(({ created_at }) => created_at.getTime());
  return {
    byPost,
    distributedMinor: lines.reduce(
      (all, row) => all + Number(row.amount_minor),
      0,
    ),
    refundMinor: refunds.reduce(
      (all, row) => all + Number(row.amount_minor),
      0,
    ),
    /** 最後に額が変わった日時 */
    adjustedMs: adjusted.length > 0 ? Math.max(...adjusted) : null,
  };
}

const calculate = (
  campaign: SettledCampaign,
  outcomes: readonly CountedOutcome[],
): Settlement =>
  settle({
    budgetMinor: Number(campaign.budget_minor),
    chargeMinor: Number(campaign.charge_minor),
    rule: toRewardRule(campaign.rule_versions),
    outcomes,
  });

/**
 * #2197 精算。成果から投稿者の報酬と店舗への返金を決め、台帳に書く。
 *
 * 【設計】
 * - 報酬の台帳は追記だけ。同じ募集を何度確定しても、台帳の行は増えない（idempotency_key）。
 * - 確定した後の取り消しは、行を直さずに逆の行を足す。支払い済みなら、次回の報酬から差し引かれる。
 * - 取り消す額は、確定したときの記録（settlements.snapshot）から計算する。いまの投稿・予約から計算し直すと、
 *   ほかの投稿者が投稿を削除しただけで取り分が増え、不正な成果を除外しても報酬が減らなくなる。
 */
@Injectable()
export class SettlementsService {
  constructor(
    private readonly money: AdsMoney,
    private readonly notices: RewardNoticesService,
  ) {}

  /** 確定する前は、いま確定した場合の結果。確定した後は、除外した成果の分を減らした現在の結果 */
  async preview(
    db: Tx,
    campaign: SettledCampaign,
  ): Promise<{ result: Settlement; outcomes: CountedOutcome[] }> {
    const outcomes =
      (await readOutcomes(db, [campaign.id])).get(campaign.id) ?? [];
    const result = calculate(campaign, outcomes);
    if (campaign.status !== 'settled') return { result, outcomes };
    const { byPost, distributedMinor, refundMinor } = await readSettledAmounts(
      db,
      campaign.id,
    );
    return {
      outcomes,
      result: {
        ...result,
        distributedMinor,
        refundMinor,
        posts: result.posts.map((post) => ({
          ...post,
          amountMinor: byPost.get(post.postId) ?? 0,
        })),
      },
    };
  }

  /** 精算を確定する。報酬を台帳へ書き、余った額を店舗へ返す */
  async confirm(
    tx: Tx,
    campaign: SettledCampaign,
    operatorId: string,
  ): Promise<void> {
    if (campaign.status !== 'settling') {
      throw conflict('CAMPAIGN_NOT_IN_STATE');
    }
    const { result, outcomes } = await this.preview(tx, campaign);
    const now = new Date();
    await tx.settlements.create({
      data: {
        campaign_id: campaign.id,
        pool_minor: result.poolMinor,
        distributed_minor: result.distributedMinor,
        refund_minor: result.refundMinor,
        snapshot: {
          rule: campaign.rule_versions.version,
          posts: result.posts,
          outcomes: outcomes.map(({ id, kind, postId, reason }) => ({
            id,
            kind,
            postId,
            reason,
          })),
        },
        confirmed_by: operatorId,
        confirmed_at: now,
      },
      select: { campaign_id: true },
    });
    const rewarded = result.posts.filter(({ amountMinor }) => amountMinor > 0);
    await tx.reward_ledger.createMany({
      data: rewarded.map(({ postId, creatorUserId, amountMinor }) => ({
        creator_user_id: creatorUserId,
        campaign_id: campaign.id,
        dish_media_id: postId,
        kind: 'confirmed',
        amount_minor: amountMinor,
        currency: campaign.currency,
        available_at: now,
        idempotency_key: `campaign:${campaign.id}:${postId}`,
      })),
      skipDuplicates: true,
    });
    await this.notices.queue(
      tx,
      campaign.store_id,
      [...new Set(rewarded.map((post) => post.creatorUserId))].map(
        (userId) => ({
          kind: 'reward_confirmed',
          userId,
          targetId: campaign.id,
        }),
      ),
    );
    await this.money.refund(tx, {
      storeId: campaign.store_id,
      campaignId: campaign.id,
      amountMinor: result.refundMinor,
      key: `settle:${campaign.id}`,
      requestedBy: null,
    });
    await tx.campaigns.update({
      where: { id: campaign.id },
      data: {
        status: 'settled',
        updated_at: now,
        lock_no: { increment: 1 },
      },
      select: { id: true },
    });
  }

  /**
   * 確定した後に成果を 1 件除いたとき、その投稿の報酬を減らして、減らした分を店舗へ返す。
   * ほかの投稿の報酬は増やさない（確定した額を、後から動かさない）。
   * 有効な成果が残らなければ、成果が 0 件の場合と同じく、支払額の残りの全額を返す。
   * 投稿者と店舗への通知は、続けて除外する間は 1 時間に 1 回だけにする。店舗へ通知するときは true を返す。
   */
  async reverse(
    tx: Tx,
    campaign: SettledCampaign,
    { outcomeId, postId }: { outcomeId: string; postId: string },
  ): Promise<boolean> {
    const outcomes =
      (await readSettledOutcomes(tx, [campaign.id])).get(campaign.id) ?? [];
    // ほかの投稿の成果は確定したときのまま計算する。先に除外した分だけ、この投稿の取り分が増えることを防ぐ
    const next = calculate(
      campaign,
      outcomes.map((outcome) =>
        outcome.postId === postId
          ? outcome
          : { ...outcome, reason: outcome.confirmedReason },
      ),
    ).posts.find((post) => post.postId === postId);
    const { byPost, refundMinor, adjustedMs } = await readSettledAmounts(
      tx,
      campaign.id,
    );
    const reversedMinor = Math.max(
      0,
      (byPost.get(postId) ?? 0) - (next?.amountMinor ?? 0),
    );
    const since = new Date(Date.now() - NOTICE_INTERVAL_MS);
    const creator = outcomes.find((outcome) => outcome.postId === postId);
    if (creator && reversedMinor > 0) {
      const { creatorUserId } = creator;
      const noticed = await tx.reward_ledger.count({
        where: {
          creator_user_id: creatorUserId,
          campaign_id: campaign.id,
          kind: 'reversed',
          created_at: { gt: since },
        },
      });
      await tx.reward_ledger.createMany({
        data: {
          creator_user_id: creatorUserId,
          campaign_id: campaign.id,
          dish_media_id: postId,
          kind: 'reversed',
          amount_minor: -reversedMinor,
          currency: campaign.currency,
          idempotency_key: `reverse:${campaign.id}:${outcomeId}`,
        },
        skipDuplicates: true,
      });
      await this.notices.queue(
        tx,
        campaign.store_id,
        noticed > 0
          ? []
          : [
              {
                kind: 'reward_reversed',
                userId: creatorUserId,
                targetId: outcomeId,
              },
            ],
      );
    }
    const isEmpty = calculate(campaign, outcomes).posts.length === 0;
    const amountMinor = isEmpty
      ? Number(campaign.charge_minor) - refundMinor
      : reversedMinor;
    await this.money.refund(tx, {
      storeId: campaign.store_id,
      campaignId: campaign.id,
      amountMinor,
      key: `reverse:${outcomeId}`,
      requestedBy: null,
    });
    return (
      amountMinor > 0 && (adjustedMs === null || adjustedMs < since.getTime())
    );
  }

  async lock(tx: Tx, id: string): Promise<SettledCampaign> {
    await tx.$queryRaw`SELECT 1 FROM ads.campaigns cam WHERE cam.id = ${id}::uuid FOR UPDATE`;
    const row = await tx.campaigns.findUnique({
      where: { id },
      include: { rule_versions: true },
    });
    if (!row) throw notFound('NOT_FOUND');
    return row;
  }
}
