import { Injectable } from '@nestjs/common';
import {
  type JudgedOutcome,
  settle,
  type Settlement,
} from '@shared/domain/ads/rewards';
import type {
  campaigns,
  rule_versions,
} from '../../../../../shared/prisma/client';
import { conflict, notFound, type Tx } from '../../../core/business';
import { AdsMoney } from './ads-money';
import { readOutcomes } from './campaign-outcomes';
import { toRewardRule } from './campaign-rows';
import { RewardNoticesService } from './reward-notices.service';

export type SettledCampaign = campaigns & { rule_versions: rule_versions };

/**
 * #2197 精算。成果から投稿者の報酬と店舗への返金を決め、台帳に書く。
 *
 * 【設計】報酬の台帳は追記だけ。同じ募集を何度確定しても、台帳の行は増えない（idempotency_key）。
 * 確定した後の取り消しは、行を直さずに逆の行を足す。支払い済みなら、次回の報酬から差し引かれる。
 */
@Injectable()
export class SettlementsService {
  constructor(
    private readonly money: AdsMoney,
    private readonly notices: RewardNoticesService,
  ) {}

  async preview(
    db: Tx,
    campaign: SettledCampaign,
  ): Promise<{ result: Settlement; outcomes: JudgedOutcome[] }> {
    const outcomes =
      (await readOutcomes(db, [campaign.id])).get(campaign.id) ?? [];
    const result = settle({
      budgetMinor: Number(campaign.budget_minor),
      chargeMinor: Number(campaign.charge_minor),
      rule: toRewardRule(campaign.rule_versions),
      outcomes,
    });
    return { result, outcomes };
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
   */
  async reverse(
    tx: Tx,
    campaign: SettledCampaign,
    { outcomeId, postId }: { outcomeId: string; postId: string },
  ): Promise<void> {
    const { result } = await this.preview(tx, campaign);
    const [confirmed] = await tx.$queryRaw<
      { creatorUserId: string; amountMinor: number }[]
    >`
      SELECT led.creator_user_id AS "creatorUserId", sum(led.amount_minor)::double precision AS "amountMinor"
      FROM ads.reward_ledger led
      WHERE led.campaign_id = ${campaign.id}::uuid AND led.dish_media_id = ${postId}::uuid
        AND led.kind IN ('confirmed', 'reversed')
      GROUP BY led.creator_user_id`;
    if (!confirmed) return;
    const next =
      result.posts.find((post) => post.postId === postId)?.amountMinor ?? 0;
    const reversedMinor = confirmed.amountMinor - next;
    if (reversedMinor <= 0) return;
    await tx.reward_ledger.createMany({
      data: {
        creator_user_id: confirmed.creatorUserId,
        campaign_id: campaign.id,
        dish_media_id: postId,
        kind: 'reversed',
        amount_minor: -reversedMinor,
        currency: campaign.currency,
        idempotency_key: `reverse:${campaign.id}:${outcomeId}`,
      },
      skipDuplicates: true,
    });
    await this.money.refund(tx, {
      storeId: campaign.store_id,
      campaignId: campaign.id,
      amountMinor: reversedMinor,
      key: `reverse:${outcomeId}`,
      requestedBy: null,
    });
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
