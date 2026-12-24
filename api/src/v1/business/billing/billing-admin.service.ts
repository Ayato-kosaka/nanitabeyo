import { Injectable } from '@nestjs/common';
import type {
  AdjustmentInput,
  BillingAdmin,
  BillingAlert,
  BillingPlan,
  ContractInput,
  ContractList,
  contractListInput,
  HeldVisit,
  StoreContractRow,
} from '@shared/contracts/billing';
import {
  billingPeriodOf,
  PlanError,
  planFromRow,
} from '@shared/domain/billing';
import type { z } from 'zod';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  unprocessable,
} from '../../../core/business';
import { decodeCursor, encodeCursor } from '../guests/guest-search';
import { fromDateColumn, toDateColumn } from '../stores/store-values';
import { BillingStore, STORE_NAME, storeNameOf } from './billing.store';
import { billingToday, dateIn, startOfDay } from './billing-dates';
import { Eligibility } from './eligibility.service';
import { InvoiceDrafts } from './invoice-drafts.service';
import { VisitCredits } from './visit-credits.service';

type Operator = ActorContext & { kind: 'operator' };
/** 引き落としを待っているだけの請求は、これを過ぎてから運営に見せる */
const UNPAID_AFTER_MS = 3 * 86_400_000;

/** #2197 運営の利用料の画面。契約・調整・保留した還元・止まっている請求 */
@Injectable()
export class BillingAdminService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly store: BillingStore,
    private readonly drafts: InvoiceDrafts,
    private readonly visits: VisitCredits,
    private readonly eligibility: Eligibility,
    private readonly audit: AuditService,
  ) {}

  async overview(): Promise<BillingAdmin> {
    const { db } = this.transaction;
    const period = billingPeriodOf(billingToday());
    const held: HeldVisit[] = [];
    const alerts: BillingAlert[] = [];
    for (const organizationId of await this.store.billedOrganizations(
      db,
      billingToday(),
    )) {
      const { name: organizationName } =
        await db.organizations.findUniqueOrThrow({
          where: { id: organizationId },
          select: { name: true },
        });
      const contracts = await this.store.contracts(db, organizationId, period);
      for (const contract of contracts) {
        if (!contract.isLatest) continue;
        const book = await this.visits.read(db, contract).catch(() => null);
        for (const visit of book?.visits ?? []) {
          const verdict = book!.verdicts.get(visit.useId);
          const isWaiting =
            verdict?.state === 'review' &&
            visit.isUsed &&
            !book!.rows.some((row) => row.useId === visit.useId);
          if (!isWaiting) continue;
          held.push({
            useId: visit.useId,
            storeId: contract.storeId,
            storeName: contract.storeName,
            organizationName,
            reservationCode: visit.reservationCode,
            serviceDate: visit.serviceDate,
            partySize: visit.partySize,
            billMinor: visit.billMinor,
            currency: contract.planRow.currency,
            reason: verdict.reason,
            settledMs: visit.settledMs,
            accountAgeDays: visit.accountAgeDays,
          });
        }
      }
      const invoices = await db.invoices.findMany({
        where: {
          organization_id: organizationId,
          status: { in: ['draft', 'open'] },
        },
        orderBy: { period_start: 'asc' },
      });
      for (const row of invoices) {
        const start = fromDateColumn(row.period_start);
        const { hold } =
          row.status === 'draft'
            ? await this.drafts.build(
                db,
                await this.store.contracts(
                  db,
                  organizationId,
                  billingPeriodOf(start),
                ),
                billingPeriodOf(start),
              )
            : {
                // 確定したのに発行できていない。決済会社とのやり取りで止まっている
                hold:
                  row.provider_invoice_id === null
                    ? ('provider_refused' as const)
                    : null,
              };
        const isUnpaid =
          row.status === 'open' &&
          Date.now() - row.finalized_at!.getTime() > UNPAID_AFTER_MS;
        if (hold === null && !isUnpaid) continue;
        alerts.push({
          organizationId,
          organizationName,
          invoiceId: row.id,
          periodStart: start,
          currency: row.currency,
          totalMinor: Number(row.total_minor),
          hold,
          issuedMs: row.finalized_at?.getTime() ?? null,
        });
      }
    }
    return { held, alerts };
  }

  decideVisit(
    useId: string,
    isApproved: boolean,
    actor: ActorContext,
  ): Promise<void> {
    return this.visits.decide(useId, isApproved, actor as Operator);
  }

  // ---- 契約 ----

  async contracts({
    q,
    cursor,
    limit,
  }: z.output<typeof contractListInput>): Promise<ContractList> {
    const { db } = this.transaction;
    const after = decodeCursor(cursor);
    const like = `%${(q ?? '').replace(/[\\%_]/g, '\\$&')}%`;
    // 表示名を決めていない店舗は公開の店名で並ぶため、並べ替えの値は SQL で作る
    const found = await db.$queryRaw<{ id: string }[]>`
      SELECT sto.id FROM business.stores sto
      JOIN business.organizations org ON org.id = sto.organization_id
      LEFT JOIN restaurants rst ON rst.id = sto.restaurant_id
      WHERE NOT sto.is_demo AND sto.status <> 'closed'
        AND (COALESCE(sto.display_name, rst.name, '') ILIKE ${like} OR org.name ILIKE ${like})
        AND (${after === null}
          OR (COALESCE(sto.display_name, rst.name, ''), sto.id) > (${String(after?.[0] ?? '')}, ${after?.[1] ?? null}::uuid))
      ORDER BY COALESCE(sto.display_name, rst.name, ''), sto.id LIMIT ${limit + 1}`;
    const order = new Map(found.map((row, index) => [row.id, index]));
    const rows = await db.stores.findMany({
      where: { id: { in: [...order.keys()] } },
      select: {
        id: true,
        ...STORE_NAME,
        organization_id: true,
        organizations: { select: { name: true } },
        subscriptions: {
          where: { status: { not: 'cancelled' } },
          include: { plan_versions: { select: { name: true } } },
        },
      },
    });
    rows.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
    const items = rows.slice(0, limit).map((row): StoreContractRow => {
      const own = row.subscriptions[0];
      const on = (at: Date | null) => at && dateIn(at);
      return {
        storeId: row.id,
        storeName: storeNameOf(row),
        organizationId: row.organization_id,
        organizationName: row.organizations.name,
        contract: own
          ? {
              planVersionId: own.plan_version_id,
              planName: own.plan_versions.name,
              status: own.status as 'trialing' | 'active' | 'past_due',
              enabledItems: own.enabled_items,
              startedOn: dateIn(own.started_at),
              trialEndsOn: on(own.trial_ends_at),
              cancelOn: on(own.cancel_at),
              lockNo: own.lock_no,
            }
          : null,
      };
    });
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.length > limit && last
          ? encodeCursor([last.storeName, last.storeId])
          : null,
      plans: await this.plans(),
    };
  }

  private async plans(): Promise<BillingPlan[]> {
    const rows = await this.transaction.db.plan_versions.findMany({
      where: { published_at: { not: null } },
      orderBy: [{ plan_code: 'asc' }, { version: 'desc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      code: row.plan_code,
      version: row.version,
      name: row.name,
      optionalItems: optionalItemsOf(row),
    }));
  }

  /** 契約を作る・変える。料金の版を替えても、確定した請求書の明細は変わらない */
  async setContract(storeId: string, input: ContractInput): Promise<void> {
    const plan = await this.transaction.db.plan_versions.findFirst({
      where: { id: input.planVersionId, published_at: { not: null } },
    });
    if (!plan) throw notFound('NOT_FOUND');
    let optional: string[];
    try {
      optional = planFromRow(plan)
        .recurringItems.filter((item) => item.isOptional)
        .map((item) => item.item);
    } catch (error) {
      if (error instanceof PlanError)
        throw unprocessable('BILLING_CONTRACT_INVALID');
      throw error;
    }
    const { startedOn, trialEndsOn, cancelOn, enabledItems, lockNo } = input;
    const isValid =
      (trialEndsOn === null || trialEndsOn >= startedOn) &&
      (cancelOn === null || cancelOn > startedOn) &&
      enabledItems.every((item) => optional.includes(item));
    if (!isValid) throw unprocessable('BILLING_CONTRACT_INVALID');
    const today = billingToday();
    const now = new Date();
    const columns = {
      plan_version_id: plan.id,
      status:
        cancelOn !== null && cancelOn <= today
          ? 'cancelled'
          : trialEndsOn !== null && trialEndsOn > today
            ? 'trialing'
            : 'active',
      enabled_items: enabledItems,
      started_at: startOfDay(startedOn),
      trial_ends_at: trialEndsOn && startOfDay(trialEndsOn),
      cancel_at: cancelOn && startOfDay(cancelOn),
      updated_at: now,
    };
    await this.transaction.run(async (tx) => {
      const store = await tx.stores.findFirst({
        where: { id: storeId, is_demo: false },
        select: { organization_id: true },
      });
      if (!store) throw notFound('NOT_FOUND');
      const organizationId = store.organization_id;
      await this.store.lock(tx, organizationId);
      const own = await tx.subscriptions.findFirst({
        where: { store_id: storeId, status: { not: 'cancelled' } },
      });
      if ((own?.lock_no ?? null) !== lockNo) throw conflict('EDITED_BY_OTHERS');
      // 1 社の請求は 1 枚で、通貨は 1 つ
      const other = await tx.subscriptions.findFirst({
        where: {
          organization_id: organizationId,
          status: { not: 'cancelled' },
          store_id: { not: storeId },
          plan_versions: { currency: { not: plan.currency } },
        },
        select: { id: true },
      });
      if (other) throw unprocessable('BILLING_CONTRACT_INVALID');
      const saved = own
        ? await tx.subscriptions.update({
            where: { id: own.id },
            data: {
              ...columns,
              // 支払いの遅れは、支払いが済むまで消さない
              ...(own.status === 'past_due' && columns.status === 'active'
                ? { status: 'past_due' }
                : {}),
              lock_no: { increment: 1 },
            },
          })
        : await tx.subscriptions.create({
            data: {
              store_id: storeId,
              organization_id: organizationId,
              ...columns,
            },
          });
      if (saved.status !== 'cancelled') {
        await this.eligibility.judge(storeId, plan, tx);
      }
      await this.audit.record(tx, {
        organizationId,
        storeId,
        action: own ? 'billing.contract_changed' : 'billing.contract_started',
        targetType: 'subscription',
        targetId: saved.id,
        detail: {
          plan: `${plan.plan_code}@${plan.version}`,
          startedOn,
          trialEndsOn,
          cancelOn,
          enabledItems,
        },
      });
    });
  }

  /** 請求した後の減額・追加。確定した請求書は変えず、次の請求に行を足す。同じ番号の送り直しは 1 回 */
  async adjust(
    storeId: string,
    { id, amountMinor, reason }: AdjustmentInput,
    actor: ActorContext,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const contract = await tx.subscriptions.findFirst({
        where: { store_id: storeId, status: { not: 'cancelled' } },
        select: { organization_id: true },
      });
      if (!contract) throw notFound('NOT_FOUND');
      const organizationId = contract.organization_id;
      await this.store.lock(tx, organizationId);
      const current = billingPeriodOf(billingToday()).start;
      const open = (await this.store.openPeriod(tx, organizationId)) ?? '';
      const { count } = await tx.credit_ledger.createMany({
        data: [
          {
            store_id: storeId,
            period_start: toDateColumn(open > current ? open : current),
            kind: 'adjustment',
            amount_minor: amountMinor,
            source_id: id,
            idempotency_key: `adjustment:${id}`,
            created_by: (actor as Operator).userId,
          },
        ],
        skipDuplicates: true,
      });
      if (count === 0) return;
      await this.audit.record(tx, {
        organizationId,
        storeId,
        action: 'billing.adjusted',
        targetType: 'store',
        targetId: storeId,
        detail: { amountMinor, reason },
      });
    });
  }
}

function optionalItemsOf(
  row: Parameters<typeof planFromRow>[0],
): BillingPlan['optionalItems'] {
  try {
    return planFromRow(row)
      .recurringItems.filter((item) => item.isOptional)
      .map(({ item, name }) => ({ item, name }));
  } catch {
    return [];
  }
}
