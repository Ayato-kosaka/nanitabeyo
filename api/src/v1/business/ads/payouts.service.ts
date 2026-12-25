import { Injectable } from '@nestjs/common';
import {
  type PayoutBatch,
  type PayoutBatches,
  REWARD_TERMS_VERSION,
} from '@shared/contracts/ads';
import { payoutPeriod, payoutSplit } from '@shared/domain/ads/payout';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  BusinessTransaction,
  conflict,
  notFound,
  type Tx,
} from '../../../core/business';
import { personOf } from '../media/photos.service';
import { fromDateColumn, toDateColumn } from '../stores/store-values';
import { AdsMoney } from './ads-money';
import { isCoveredByPayout, readRule, toPayoutRule } from './campaign-rows';
import { RewardNoticesService } from './reward-notices.service';

const CURRENCY = 'JPY';
const MAX_BATCHES = 24;

/**
 * #2197 投稿者への月ごとの振込。前月の末日までに確定した報酬を、管理者の承認の後に振り込む。
 *
 * 【設計】精算を確定した運営者は、その報酬の振込を承認できない（1 人で支払いを完結させない）。
 */
@Injectable()
export class PayoutsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly money: AdsMoney,
    private readonly notices: RewardNoticesService,
  ) {}

  async list(): Promise<PayoutBatches> {
    const rows = await this.transaction.db.$queryRaw<PayoutBatch[]>`
      SELECT bat.id, bat.period_start::text AS "periodStart", bat.status,
        count(itm.id)::int AS creators,
        COALESCE(sum(itm.gross_minor), 0)::double precision AS "grossMinor",
        COALESCE(sum(itm.fee_minor), 0)::double precision AS "feeMinor",
        COALESCE(sum(itm.net_minor), 0)::double precision AS "netMinor",
        (count(*) FILTER (WHERE itm.status = 'failed'))::int AS failed, ${CURRENCY} AS currency,
        extract(epoch FROM bat.approved_at)::double precision * 1000 AS "approvedMs"
      FROM ads.payout_batches bat LEFT JOIN ads.payout_items itm ON itm.batch_id = bat.id
      GROUP BY bat.id ORDER BY bat.period_start DESC LIMIT ${MAX_BATCHES}`;
    return { items: rows, money: this.money.mode };
  }

  /**
   * 前月分の振込の一覧を作る。最低額に満たない報酬は一覧に入れず、台帳に残して翌月へ繰り越す。
   * 振込手数料は投稿者の負担なので、控除への同意（いまの版の条件）が済んだ人だけを対象にする。
   */
  async draft(now = new Date()): Promise<boolean> {
    return this.transaction.run(async (tx) => {
      const rule = await readRule(tx);
      if (!rule) return false;
      const { periodStart, closesAt } = payoutPeriod(now);
      const exists = await tx.payout_batches.count({
        where: { period_start: toDateColumn(periodStart) },
      });
      if (exists > 0) return false;
      // 締めた後の取り消しも差し引く。確定した額と、いまの残りの小さいほうを払う
      const rows = await tx.$queryRaw<
        { creatorUserId: string; amountMinor: number }[]
      >`
        SELECT led.creator_user_id AS "creatorUserId",
          LEAST(sum(led.amount_minor), COALESCE(sum(led.amount_minor) FILTER (WHERE led.created_at < ${closesAt}), 0))::double precision AS "amountMinor"
        FROM ads.reward_ledger led
        JOIN ads.creator_accounts acc ON acc.user_id = led.creator_user_id
          AND acc.status = 'active' AND acc.terms_version = ${REWARD_TERMS_VERSION}
        WHERE led.currency = ${CURRENCY}
        GROUP BY led.creator_user_id`;
      const payoutRule = toPayoutRule(rule);
      const items = rows.flatMap(({ creatorUserId, amountMinor }) => {
        const split = payoutSplit(amountMinor, payoutRule);
        return split ? [{ creatorUserId, amountMinor, ...split }] : [];
      });
      if (items.length === 0) return false;
      const batch = await tx.payout_batches.create({
        data: { period_start: toDateColumn(periodStart) },
        select: { id: true },
      });
      await tx.payout_items.createMany({
        data: items.map(
          ({ creatorUserId, amountMinor, feeMinor, netMinor }) => ({
            batch_id: batch.id,
            creator_user_id: creatorUserId,
            gross_minor: amountMinor,
            fee_minor: feeMinor,
            net_minor: netMinor,
            idempotency_key: `${periodStart}:${creatorUserId}`,
          }),
        ),
      });
      return true;
    });
  }

  async approve(id: string, actor: ActorContext): Promise<PayoutBatches> {
    this.money.assertOpen();
    await this.transaction.run(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM ads.payout_batches bat WHERE bat.id = ${id}::uuid FOR UPDATE`;
      const batch = await tx.payout_batches.findUnique({
        where: { id },
        include: { payout_items: { orderBy: { id: 'asc' } } },
      });
      if (!batch) throw notFound('NOT_FOUND');
      if (batch.status !== 'draft') throw conflict('CAMPAIGN_NOT_IN_STATE');
      await this.assertOtherOperator(tx, id, personOf(actor));
      const now = new Date();
      const period = fromDateColumn(batch.period_start);
      for (const item of batch.payout_items) {
        // 一覧を作った後に取り消された報酬は払わない
        const {
          _sum: { amount_minor: balance },
        } = await tx.reward_ledger.aggregate({
          where: { creator_user_id: item.creator_user_id, currency: CURRENCY },
          _sum: { amount_minor: true },
        });
        const isPayable = balance !== null && balance >= item.gross_minor;
        await tx.payout_items.update({
          where: { id: item.id },
          data: {
            status: isPayable ? 'paid' : 'failed',
            updated_at: now,
            ...(isPayable && {
              provider_transfer_id: this.money.transfer(item.id).transferId,
            }),
          },
          select: { id: true },
        });
        await this.notify(
          tx,
          item,
          isPayable ? 'payout_paid' : 'payout_failed',
        );
        if (!isPayable) continue;
        await tx.reward_ledger.createMany({
          data: {
            creator_user_id: item.creator_user_id,
            kind: 'paid',
            amount_minor: -item.gross_minor,
            currency: CURRENCY,
            idempotency_key: `payout:${period}:${item.creator_user_id}`,
          },
          skipDuplicates: true,
        });
      }
      await tx.payout_batches.update({
        where: { id },
        data: {
          status: 'done',
          approved_by: personOf(actor),
          approved_at: now,
        },
        select: { id: true },
      });
    });
    this.notices.send();
    return this.list();
  }

  /** 送信待ちは店舗ごとに持つため、その人の報酬が発生した募集の店舗に積む */
  private async notify(
    tx: Tx,
    item: { id: string; creator_user_id: string },
    kind: 'payout_paid' | 'payout_failed',
  ): Promise<void> {
    const reward = await tx.reward_ledger.findFirst({
      where: {
        creator_user_id: item.creator_user_id,
        campaign_id: { not: null },
      },
      orderBy: { created_at: 'desc' },
      select: { campaigns: { select: { store_id: true } } },
    });
    if (!reward?.campaigns) return;
    await this.notices.queue(tx, reward.campaigns.store_id, [
      { kind, userId: item.creator_user_id, targetId: item.id },
    ]);
  }

  private async assertOtherOperator(
    tx: Tx,
    batchId: string,
    operatorId: string,
  ): Promise<void> {
    const [{ isOwn }] = await tx.$queryRaw<{ isOwn: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM ads.payout_items itm
        JOIN ads.reward_ledger led ON led.creator_user_id = itm.creator_user_id AND led.kind = 'confirmed'
        JOIN ads.settlements stl ON stl.campaign_id = led.campaign_id AND stl.confirmed_by = ${operatorId}::uuid
        WHERE itm.batch_id = ${batchId}::uuid AND NOT ${isCoveredByPayout({
          creatorUserId: Prisma.sql`led.creator_user_id`,
          confirmedAt: Prisma.sql`led.created_at`,
        })}
      ) AS "isOwn"`;
    if (isOwn) throw conflict('OTHER_OPERATOR_REQUIRED');
  }
}
