import { Injectable } from '@nestjs/common';
import {
  billingPeriodOf,
  type DiscountRule,
  type PlanVersion,
} from '@shared/domain/billing';
import { addDays } from '@shared/domain/serviceDate';
import {
  type CouponVisit,
  creditPeriodOf,
  judgeVisits,
  planVisitCredits,
  type VisitCreditRow,
  type VisitVerdict,
} from '@shared/domain/visitCredit';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type Tx,
} from '../../../core/business';
import { fromDateColumn, toDateColumn } from '../stores/store-values';
import { BillingStore, type Contract, planOf } from './billing.store';
import { billingToday } from './billing-dates';

/** さかのぼって見直す来店。これより古い来店の取り消しは、運営が調整の行で直す */
const LOOK_BACK_DAYS = 130;

export type VisitRow = CouponVisit & {
  storeId: string;
  partySize: number;
  reservationCode: string;
  couponTitle: string;
  billMinor: number | null;
};
export type VisitBook = {
  rule: Extract<DiscountRule, { kind: 'visit_credit' }>;
  visits: VisitRow[];
  verdicts: Map<string, VisitVerdict>;
  rows: VisitCreditRow[];
};
export const visitRuleOf = (plan: PlanVersion) =>
  plan.discountRules.find((rule) => rule.kind === 'visit_credit') ?? null;

/** #2197 クーポンの来店による還元の記帳。規則は shared/domain/visitCredit.ts */
@Injectable()
export class VisitCredits {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly store: BillingStore,
    private readonly audit: AuditService,
  ) {}

  /** 会社の全店舗の還元を、いまの来店に合わせる。何度動かしても同じ来店は 1 回 */
  async reconcile(
    organizationId: string,
    contracts: readonly Contract[],
  ): Promise<number> {
    let count = 0;
    for (const contract of contracts) {
      if (!contract.isLatest) continue;
      count += await this.transaction.run(async (tx) => {
        await this.store.lock(tx, organizationId);
        const book = await this.read(tx, contract);
        if (!book) return 0;
        const { rule, visits, verdicts, rows } = book;
        const added = planVisitCredits({
          today: billingToday(),
          openPeriod: (await this.store.openPeriod(tx, organizationId)) ?? '',
          amountMinor: rule.amountMinor,
          visits,
          verdicts,
          rows,
          usedByPeriod: await this.usedByPeriod(tx, contract, rule.rule),
        });
        await this.append(tx, contract.storeId, rows, added, null);
        return added.length;
      });
    }
    return count;
  }

  /** 契約に来店の還元が無ければ null */
  async read(tx: Tx, contract: Contract): Promise<VisitBook | null> {
    const rule = visitRuleOf(planOf(contract));
    if (!rule) return null;
    const { storeId, startedOn } = contract;
    const from = addDays(billingToday(), -LOOK_BACK_DAYS);
    const found = await tx.$queryRaw<
      (Omit<VisitRow, 'billMinor'> & { billMinor: bigint | null })[]
    >`
      SELECT cre.id AS "useId", cre.user_id AS "userId", cre.store_id AS "storeId",
        res.service_date::text AS "serviceDate", res.party_size AS "partySize",
        res.code AS "reservationCode", cpn.title AS "couponTitle",
        cre.status IN ('settled', 'credited') AS "isUsed", cre.bill_minor AS "billMinor",
        (extract(epoch FROM cre.settled_at) * 1000)::double precision AS "settledMs",
        EXISTS (SELECT 1 FROM business.members mem WHERE mem.organization_id = sto.organization_id
          AND mem.user_id = cre.user_id) AS "isOwnStore",
        (SELECT GREATEST(0, res.service_date - (usr.created_at AT TIME ZONE sto.timezone)::date)
          FROM users usr WHERE usr.id = cre.user_id)::int AS "accountAgeDays"
      FROM ads.coupon_redemptions cre
      JOIN ads.coupons cpn ON cpn.id = cre.coupon_id
      JOIN booking.reservations res ON res.id = cre.reservation_id
      JOIN business.stores sto ON sto.id = cre.store_id
      WHERE cre.store_id = ${storeId}::uuid AND res.service_date >= ${from}::date
        AND (cre.status IN ('settled', 'credited')
          OR EXISTS (SELECT 1 FROM payments.credit_ledger led WHERE led.source_id = cre.id))
      ORDER BY res.service_date, cre.settled_at, cre.id`;
    const visits = found.map((row) => ({
      ...row,
      billMinor: row.billMinor === null ? null : Number(row.billMinor),
    }));
    const rows = await tx.credit_ledger.findMany({
      where: {
        store_id: storeId,
        source_id: { in: visits.map((visit) => visit.useId) },
        kind: { in: ['visit_credit', 'reversal'] },
      },
      orderBy: { id: 'asc' },
    });
    return {
      rule,
      visits,
      verdicts: judgeVisits(visits, rule.visits, startedOn),
      rows: rows.map((row) => ({
        useId: row.source_id!,
        period: fromDateColumn(row.period_start),
        kind: row.kind as VisitCreditRow['kind'],
        amountMinor: Number(row.amount_minor),
      })),
    };
  }

  /** 確定した月ごとに、来店の還元として実際に差し引いた額 */
  private async usedByPeriod(
    tx: Tx,
    { storeId }: Contract,
    rule: string,
  ): Promise<Map<string, number>> {
    const rows = await tx.$queryRaw<{ period: string; used: bigint }[]>`
      SELECT inv.period_start::text AS period,
        COALESCE(sum(-lin.amount_minor) FILTER (WHERE lin.rule = ${rule} AND lin.amount_minor < 0), 0)::bigint AS used
      FROM payments.invoices inv
      LEFT JOIN payments.invoice_lines lin ON lin.invoice_id = inv.id AND lin.store_id = ${storeId}::uuid
      WHERE inv.status <> 'draft'
        AND inv.organization_id = (SELECT sto.organization_id FROM business.stores sto WHERE sto.id = ${storeId}::uuid)
      GROUP BY inv.period_start`;
    return new Map(rows.map((row) => [row.period, Number(row.used)]));
  }

  private async append(
    tx: Tx,
    storeId: string,
    existing: readonly VisitCreditRow[],
    added: readonly VisitCreditRow[],
    createdBy: string | null,
  ): Promise<void> {
    for (const row of added) {
      const before = existing.filter((own) => own.useId === row.useId).length;
      await tx.credit_ledger.create({
        data: {
          store_id: storeId,
          period_start: toDateColumn(row.period),
          kind: row.kind,
          amount_minor: row.amountMinor,
          source_id: row.useId,
          idempotency_key: `visit:${row.useId}:${before}`,
          created_by: createdBy,
        },
        select: { id: true },
      });
    }
  }

  // ---- 運営 ----

  /** 自動で保留した 1 組を決める。還元しない場合も 0 円の行を残し、あとから足されないようにする */
  async decide(
    useId: string,
    isApproved: boolean,
    actor: ActorContext & { kind: 'operator' },
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const use = await tx.coupon_redemptions.findUnique({
        where: { id: useId },
        select: {
          store_id: true,
          stores: { select: { organization_id: true } },
        },
      });
      if (!use) throw notFound('NOT_FOUND');
      const organizationId = use.stores.organization_id;
      await this.store.lock(tx, organizationId);
      const contract = (
        await this.store.contracts(
          tx,
          organizationId,
          billingPeriodOf(billingToday()),
        )
      ).find((row) => row.storeId === use.store_id && row.isLatest);
      const book = contract && (await this.read(tx, contract));
      const visit = book?.visits.find((row) => row.useId === useId);
      const isWaiting =
        visit &&
        book!.verdicts.get(useId)?.state === 'review' &&
        !book!.rows.some((row) => row.useId === useId);
      if (!isWaiting) throw conflict('EDITED_BY_OTHERS');
      const openPeriod =
        (await this.store.openPeriod(tx, organizationId)) ?? '';
      const amountMinor = isApproved ? book!.rule.amountMinor : 0;
      const row: VisitCreditRow = {
        useId,
        period: creditPeriodOf(visit.serviceDate, openPeriod),
        kind: 'visit_credit',
        amountMinor,
      };
      await this.append(tx, use.store_id, book!.rows, [row], actor.userId);
      await this.audit.record(tx, {
        organizationId,
        storeId: use.store_id,
        action: isApproved
          ? 'billing.visit_approved'
          : 'billing.visit_declined',
        targetType: 'coupon_redemption',
        targetId: useId,
      });
    });
  }
}
