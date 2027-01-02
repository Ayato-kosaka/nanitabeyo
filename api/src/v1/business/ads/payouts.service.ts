import { Injectable } from '@nestjs/common';
import type { PayoutBatch, PayoutBatches } from '@shared/contracts/ads';
import {
  PAYOUT_TIME_ZONE,
  payoutDate,
  payoutPeriod,
  payoutSplit,
} from '@shared/domain/ads/payout';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  BusinessTransaction,
  conflict,
  notFound,
  type Tx,
} from '../../../core/business';
import { personOf } from '../media/photos.service';
import { toDateColumn } from '../stores/store-values';
import { AdsMoney } from './ads-money';
import {
  dateOf,
  isCoveredByPayout,
  readRule,
  toPayoutRule,
} from './campaign-rows';
import { hasAgreedTo } from './creator-consent';
import { RewardNoticesService } from './reward-notices.service';

const CURRENCY = 'JPY';
const MAX_BATCHES = 24;

/**
 * #2197 投稿者への月ごとの振込。前月の末日までに確定した報酬を、管理者の承認の後、振込予定日に振り込む。
 *
 * 【設計】
 * - 精算を確定した運営者は、その報酬の振込を承認できない（1 人で支払いを完結させない）。
 * - 承認では振り込まない。振込予定日が来た後に AdsClock が実行する（transferDue）。投稿者に示した日より前に振り込むと、
 *   それまでに見つかった不正を止められない。
 * - 振込の時点で、残高と受け取りの停止を確認し直す。振り込めない分は台帳に残り、翌月へ繰り越す。
 */
@Injectable()
export class PayoutsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly money: AdsMoney,
    private readonly notices: RewardNoticesService,
  ) {}

  async list(): Promise<PayoutBatches> {
    const { db } = this.transaction;
    const rule = await readRule(db);
    const rows = await db.$queryRaw<Omit<PayoutBatch, 'payoutOn'>[]>`
      SELECT bat.id, bat.period_start::text AS "periodStart", bat.status,
        count(itm.id)::int AS creators,
        COALESCE(sum(itm.gross_minor), 0)::double precision AS "grossMinor",
        COALESCE(sum(itm.fee_minor), 0)::double precision AS "feeMinor",
        COALESCE(sum(itm.net_minor), 0)::double precision AS "netMinor",
        (count(*) FILTER (WHERE itm.status = 'failed'))::int AS failed, ${CURRENCY} AS currency,
        extract(epoch FROM bat.approved_at)::double precision * 1000 AS "approvedMs"
      FROM ads.payout_batches bat JOIN ads.payout_items itm ON itm.batch_id = bat.id
      GROUP BY bat.id ORDER BY bat.period_start DESC LIMIT ${MAX_BATCHES}`;
    return {
      items: rows.map((row) => ({
        ...row,
        payoutOn: payoutDate(
          new Date(),
          rule?.payout_day ?? 1,
          row.periodStart,
        ),
      })),
      money: this.money.mode,
    };
  }

  /**
   * 前月分の振込の一覧を作る。最低額に満たない報酬は一覧に入れず、台帳に残して翌月へ繰り越す。
   * 振込手数料は投稿者の負担なので、控除への同意（いまの条件）が済んだ人だけを対象にする。
   *
   * 対象者がいない月も «処理済み» の行を残す。残さないと、月の途中で同意した人だけの一覧が後から作られ、
   * 過ぎた日が振込予定日になる。月の途中で同意した人の報酬は、翌月分に入る。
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
      // 締めた後の取り消しも差し引く。確定した額と、いまの残りの小さいほうを払う。
      // 前の月の一覧がまだ振り込まれていなければ、その額は残高にあるので差し引く（同じ報酬を 2 回載せない）
      const rows = await tx.$queryRaw<
        { creatorUserId: string; amountMinor: number }[]
      >`
        SELECT led.creator_user_id AS "creatorUserId",
          (LEAST(sum(led.amount_minor), COALESCE(sum(led.amount_minor) FILTER (WHERE led.created_at < ${closesAt}), 0))
            - COALESCE((SELECT sum(itm.gross_minor) FROM ads.payout_items itm
                WHERE itm.creator_user_id = led.creator_user_id AND itm.status = 'pending'), 0))::double precision AS "amountMinor"
        FROM ads.reward_ledger led
        WHERE led.currency = ${CURRENCY}
        GROUP BY led.creator_user_id`;
      const accounts = await tx.creator_accounts.findMany({
        where: {
          status: 'active',
          user_id: { in: rows.map(({ creatorUserId }) => creatorUserId) },
        },
        include: { rule_versions: true },
      });
      const agreed = new Set(
        accounts
          .filter((account) => hasAgreedTo(account, rule))
          .map(({ user_id }) => user_id),
      );
      const payoutRule = toPayoutRule(rule);
      const items = rows.flatMap(({ creatorUserId, amountMinor }) => {
        const split = agreed.has(creatorUserId)
          ? payoutSplit(amountMinor, payoutRule)
          : null;
        return split ? [{ creatorUserId, amountMinor, ...split }] : [];
      });
      const batch = await tx.payout_batches.create({
        data: {
          period_start: toDateColumn(periodStart),
          status: items.length === 0 ? 'done' : 'draft',
        },
        select: { id: true },
      });
      if (items.length === 0) return false;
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

  /** 振込を承認する。振込は、振込予定日に行う（予定日を過ぎていれば、次の定時処理で行う） */
  async approve(id: string, actor: ActorContext): Promise<PayoutBatches> {
    this.money.assertOpen();
    await this.transaction.run(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM ads.payout_batches bat WHERE bat.id = ${id}::uuid FOR UPDATE`;
      const batch = await tx.payout_batches.findUnique({
        where: { id },
        select: { status: true },
      });
      if (!batch) throw notFound('NOT_FOUND');
      if (batch.status !== 'draft') throw conflict('CAMPAIGN_NOT_IN_STATE');
      await this.assertOtherOperator(tx, id, personOf(actor));
      await tx.payout_batches.update({
        where: { id },
        data: {
          status: 'approved',
          approved_by: personOf(actor),
          approved_at: new Date(),
        },
        select: { id: true },
      });
    });
    return this.list();
  }

  /** 承認済みで、振込予定日が来た一覧を振り込む。古い月から行う。行った一覧の数を返す */
  async transferDue(now = new Date()): Promise<number> {
    if (this.money.mode === 'off') return 0;
    const count = await this.transaction.run(async (tx) => {
      const rule = await readRule(tx);
      if (!rule) return 0;
      const batches = await tx.$queryRaw<{ id: string; periodStart: string }[]>`
        SELECT bat.id, bat.period_start::text AS "periodStart" FROM ads.payout_batches bat
        WHERE bat.status = 'approved' ORDER BY bat.period_start FOR UPDATE SKIP LOCKED`;
      const today = dateOf(now, PAYOUT_TIME_ZONE);
      const due = batches.filter(
        ({ periodStart }) =>
          payoutDate(now, rule.payout_day, periodStart) <= today,
      );
      for (const batch of due) await this.transfer(tx, batch);
      return due.length;
    });
    if (count > 0) this.notices.send();
    return count;
  }

  private async transfer(
    tx: Tx,
    { id, periodStart }: { id: string; periodStart: string },
  ): Promise<void> {
    const items = await tx.payout_items.findMany({
      where: { batch_id: id, status: 'pending' },
      orderBy: { creator_user_id: 'asc' },
    });
    const now = new Date();
    for (const item of items) {
      // 停止と同時に実行されても、停止した人へ振り込まないよう、登録の行をロックしてから確認する
      const [account] = await tx.$queryRaw<{ status: string }[]>`
        SELECT acc.status FROM ads.creator_accounts acc WHERE acc.user_id = ${item.creator_user_id}::uuid FOR UPDATE`;
      // 一覧を作った後に取り消された報酬は払わない
      const {
        _sum: { amount_minor: balance },
      } = await tx.reward_ledger.aggregate({
        where: { creator_user_id: item.creator_user_id, currency: CURRENCY },
        _sum: { amount_minor: true },
      });
      const isPayable =
        account?.status === 'active' &&
        balance !== null &&
        balance >= item.gross_minor;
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
      await this.notify(tx, item, isPayable ? 'payout_paid' : 'payout_failed');
      if (!isPayable) continue;
      await tx.reward_ledger.createMany({
        data: {
          creator_user_id: item.creator_user_id,
          kind: 'paid',
          amount_minor: -item.gross_minor,
          currency: CURRENCY,
          idempotency_key: `payout:${periodStart}:${item.creator_user_id}`,
        },
        skipDuplicates: true,
      });
    }
    await tx.payout_batches.update({
      where: { id },
      data: { status: 'done' },
      select: { id: true },
    });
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
