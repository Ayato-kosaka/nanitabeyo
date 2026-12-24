import { Injectable } from '@nestjs/common';
import {
  type BillingPeriod,
  billingPeriodOf,
  type CreditEntry,
  type EligibilityDay,
  planFromRow,
  type PlanVersion,
  type PriceAgreement,
  type StoreBillingInput,
  type TaxRate,
} from '@shared/domain/billing';
import { Prisma } from '../../../../../shared/prisma/client';
import type { Tx } from '../../../core/business';
import { fromDateColumn, toDateColumn } from '../stores/store-values';
import { dateIn, previousPeriod } from './billing-dates';
import { Eligibility } from './eligibility.service';

const { sql } = Prisma;

export const STORE_NAME = {
  display_name: true,
  restaurants: { select: { name: true } },
} satisfies Prisma.storesSelect;
/** 店舗が表示名を決めていなければ、公開されている店名 */
export const storeNameOf = (
  row: Prisma.storesGetPayload<{ select: typeof STORE_NAME }>,
): string => row.display_name ?? row.restaurants?.name ?? '';

export type Contract = {
  id: string;
  storeId: string;
  storeName: string;
  status: 'trialing' | 'active' | 'past_due' | 'cancelled';
  planVersionId: string;
  planName: string;
  planRow: Parameters<typeof planFromRow>[0];
  enabledItems: string[];
  startedOn: string;
  trialEndsOn: string | null;
  cancelOn: string | null;
  /** 同じ店舗に終わった契約と新しい契約があるとき、使った分と還元は新しいほうだけで数える */
  isLatest: boolean;
};

/** #2197 利用料の計算に要る DB の読み取り。計算はしない */
@Injectable()
export class BillingStore {
  constructor(private readonly eligibility: Eligibility) {}

  /** 会社ごとに 1 列に並べる。還元・請求の確定・調整が同時に動いても、確定した月へ後から足さない */
  async lock(tx: Tx, organizationId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`billing:${organizationId}`}, 0))`;
  }

  /** この月の請求に関わる契約。前の月の途中で終わった契約は、使った分だけが残る */
  async contracts(
    tx: Tx,
    organizationId: string,
    period: BillingPeriod,
  ): Promise<Contract[]> {
    const rows = await tx.subscriptions.findMany({
      where: { organization_id: organizationId, stores: { is_demo: false } },
      include: {
        plan_versions: true,
        stores: { select: STORE_NAME },
      },
      orderBy: { created_at: 'desc' },
    });
    const seen = new Set<string>();
    return rows
      .map((row): Contract => {
        const isLatest = !seen.has(row.store_id);
        seen.add(row.store_id);
        const on = (at: Date | null) => at && dateIn(at);
        return {
          id: row.id,
          storeId: row.store_id,
          storeName: storeNameOf(row.stores),
          status: row.status as Contract['status'],
          planVersionId: row.plan_version_id,
          planName: row.plan_versions.name,
          planRow: row.plan_versions,
          enabledItems: row.enabled_items,
          startedOn: dateIn(row.started_at),
          trialEndsOn: on(row.trial_ends_at),
          cancelOn: on(row.cancel_at),
          isLatest,
        };
      })
      .filter(
        ({ status, cancelOn, startedOn }) =>
          startedOn < period.end &&
          (status !== 'cancelled' || cancelOn !== null) &&
          (cancelOn === null || cancelOn > previousPeriod(period).start),
      )
      .sort((a, b) => a.storeName.localeCompare(b.storeName, 'ja'));
  }

  /** 1 か月の計算に渡す形。使った分と還元は前の月のもの（還元は、請求の月を付けて記帳してある） */
  async inputs(
    tx: Tx,
    contracts: readonly Contract[],
    period: BillingPeriod,
    today: string,
  ): Promise<StoreBillingInput[]> {
    const storeIds = [...new Set(contracts.map((row) => row.storeId))];
    const history = await this.eligibility.history(tx, storeIds, today);
    const agreements = await tx.price_agreements.findMany({
      where: {
        store_id: { in: storeIds },
        effective_from: { lt: toDateColumn(period.end) },
        effective_to: { gt: toDateColumn(period.start) },
      },
    });
    const credits = await tx.credit_ledger.findMany({
      where: {
        store_id: { in: storeIds },
        period_start: toDateColumn(period.start),
      },
      orderBy: { id: 'asc' },
    });
    const inputs: StoreBillingInput[] = [];
    for (const contract of contracts) {
      const { storeId, isLatest } = contract;
      const isOwn = (row: { store_id: string }) => row.store_id === storeId;
      inputs.push({
        storeId,
        subscriptionId: contract.id,
        plan: planOf(contract),
        enabledItems: contract.enabledItems,
        startedOn: contract.startedOn,
        trialEndsOn: contract.trialEndsOn,
        cancelOn: contract.cancelOn,
        eligibility: (history.get(storeId) ?? []) as EligibilityDay[],
        agreements: agreements.filter(isOwn).map(
          (row): PriceAgreement => ({
            appliesTo: row.applies_to,
            label: row.label,
            amountMinor: Number(row.amount_minor),
            effectiveFrom: fromDateColumn(row.effective_from),
            effectiveTo: fromDateColumn(row.effective_to),
          }),
        ),
        usage: isLatest
          ? await this.usage(tx, contract, previousPeriod(period))
          : [],
        credits: isLatest
          ? credits.filter(isOwn).map((row) => ({
              kind: row.kind as CreditEntry['kind'],
              amountMinor: Number(row.amount_minor),
            }))
          : [],
      });
    }
    return inputs;
  }

  private async usage(
    tx: Tx,
    { storeId, startedOn }: Contract,
    used: BillingPeriod,
  ): Promise<{ item: string; quantity: number }[]> {
    const rows = await tx.$queryRaw<{ item: string; quantity: bigint }[]>`
      SELECT usg.item, sum(usg.quantity)::bigint AS quantity
      FROM payments.usage_records usg JOIN business.stores sto ON sto.id = usg.store_id
      WHERE usg.store_id = ${storeId}::uuid
        AND (usg.occurred_at AT TIME ZONE sto.timezone)::date >= GREATEST(${used.start}::date, ${startedOn}::date)
        AND (usg.occurred_at AT TIME ZONE sto.timezone)::date < ${used.end}::date
      GROUP BY usg.item ORDER BY usg.item`;
    return rows.map((row) => ({
      item: row.item,
      quantity: Number(row.quantity),
    }));
  }

  async taxRates(tx: Tx): Promise<TaxRate[]> {
    const rows = await tx.tax_rates.findMany({ where: { country: 'JP' } });
    return rows.map((row) => ({
      category: row.category as TaxRate['category'],
      validFrom: fromDateColumn(row.valid_from),
      rateBp: row.rate_bp,
    }));
  }

  /** 最後に確定した請求の次の月。まだ 1 枚も確定していなければ null */
  async openPeriod(tx: Tx, organizationId: string): Promise<string | null> {
    const last = await tx.invoices.findFirst({
      where: { organization_id: organizationId, status: { not: 'draft' } },
      select: { period_end: true },
      orderBy: { period_start: 'desc' },
    });
    return last && fromDateColumn(last.period_end);
  }

  /** 請求をまとめる会社。契約が続いているか、直近に終わったもの */
  async billedOrganizations(tx: Tx, today: string): Promise<string[]> {
    const { start } = previousPeriod(billingPeriodOf(today));
    const rows = await tx.$queryRaw<{ id: string }[]>(sql`
      SELECT DISTINCT sub.organization_id AS id FROM payments.subscriptions sub
      JOIN business.stores sto ON sto.id = sub.store_id AND NOT sto.is_demo
      WHERE sub.status <> 'cancelled' OR sub.cancel_at >= ${toDateColumn(start)}
      UNION SELECT inv.organization_id FROM payments.invoices inv WHERE inv.status IN ('draft', 'open')`);
    return rows.map((row) => row.id).sort();
  }
}

export const planOf = (contract: Contract): PlanVersion =>
  planFromRow(contract.planRow);
