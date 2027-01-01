import { Injectable } from '@nestjs/common';
import type { HoldReason } from '@shared/contracts/billing';
import {
  allocateTax,
  type BillingPeriod,
  billingPeriodOf,
  expectedAttempts,
  INVOICE_ISSUE_DAY,
  PAYMENT_DUE_DAYS,
} from '@shared/domain/billing';
import { addDays } from '@shared/domain/serviceDate';
import { env } from '../../../core/config/env';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type Tx,
} from '../../../core/business';
import { AppLoggerService } from '../../../core/logger/logger.service';
import { askGateway, isGatewayError } from '../payments/gateway/ask-gateway';
import { fromDateColumn } from '../stores/store-values';
import { BillingCustomers } from './billing-customers.service';
import { BillingStore, STORE_NAME, storeNameOf } from './billing.store';
import {
  billingToday,
  dateIn,
  daysSince,
  previousPeriod,
} from './billing-dates';
import {
  type InvoiceIssuer,
  type InvoiceState,
  InvoiceTotalMismatch,
} from './gateway/billing-gateway';
import { BillingGateways } from './gateway/billing-gateways';
import { InvoiceDrafts } from './invoice-drafts.service';

/** 請求書に載せる発行者。登録番号は、登録が済むまで空にする */
export const issuerNow = (): InvoiceIssuer => ({
  name: env.BILLING_ISSUER_NAME ?? 'なに食べよ',
  address: env.BILLING_ISSUER_ADDRESS ?? null,
  registrationNumber: env.BILLING_REGISTRATION_NUMBER ?? null,
});

type InvoiceRow = NonNullable<Awaited<ReturnType<InvoiceRuns['find']>>>;

/**
 * #2197 毎月の請求書の作成 → 確定 → 発行 → 引き落とし。
 *
 * 【設計】
 * - 毎日動かす。1 日から 4 日は作り直すだけで、5 日に確定する。動かなかった日があっても、次の日に追いつく。
 * - 1 段ごとに DB へ書き留めてから次へ進む。どこで落ちても、続きから始まり、二重に請求しない。
 *   確定（DB）→ 発行（番号を書き留める）→ 引き落とし（番号と回数を冪等の鍵にする）。
 * - 確定した請求書の明細は変えない。直すときは、次の請求に行を足す。
 */
@Injectable()
export class InvoiceRuns {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly store: BillingStore,
    private readonly drafts: InvoiceDrafts,
    private readonly customers: BillingCustomers,
    private readonly gateways: BillingGateways,
    private readonly audit: AuditService,
    private readonly logger: AppLoggerService,
  ) {}

  /** 1 つの会社の、今日の分をすべて進める */
  async run(organizationId: string): Promise<void> {
    const current = billingPeriodOf(billingToday());
    // 前の月までに止まったままの請求書から先に作り直す
    const stuck = await this.transaction.db.invoices.findMany({
      where: { organization_id: organizationId, status: 'draft' },
      select: { period_start: true },
      orderBy: { period_start: 'asc' },
    });
    const periods = [
      ...new Set([
        ...stuck.map((row) => fromDateColumn(row.period_start)),
        current.start,
      ]),
    ].sort();
    for (const start of periods) {
      const period = billingPeriodOf(start);
      const hold = await this.close(organizationId, period);
      if (hold && this.isDue(period)) this.report(organizationId, start, hold);
    }
    await this.collect(organizationId);
  }

  private isDue(period: BillingPeriod): boolean {
    return billingToday() >= addDays(period.start, INVOICE_ISSUE_DAY - 1);
  }

  /** 作り直して、確定の日を過ぎていれば確定する。止める理由があれば返す */
  close(
    organizationId: string,
    period: BillingPeriod,
  ): Promise<HoldReason | null> {
    return this.transaction.run(
      async (tx) => {
        await this.store.lock(tx, organizationId);
        const contracts = await this.store.contracts(
          tx,
          organizationId,
          period,
        );
        const { draft, hold } = await this.drafts.build(tx, contracts, period);
        // 請求する行が 1 つも無い月は、請求書を作らない
        if (draft?.lines.length === 0 && hold === null) {
          await tx.invoices.deleteMany({
            where: {
              organization_id: organizationId,
              period_start: new Date(`${period.start}T00:00:00Z`),
              status: 'draft',
            },
          });
          return null;
        }
        const invoice = await this.drafts.open(tx, organizationId, period);
        if (invoice.status !== 'draft') return null;
        if (draft) await this.drafts.save(tx, invoice.id, draft);
        if (hold !== null || !this.isDue(period)) return hold;
        const now = new Date(Date.now());
        await tx.invoices.update({
          where: { id: invoice.id },
          data: draft.isBillable
            ? { status: 'open', finalized_at: now }
            : { status: 'paid', finalized_at: now, paid_at: now },
          select: { id: true },
        });
        return null;
      },
      { timeoutMs: 30_000 },
    );
  }

  /** 確定した請求書を発行し、引き落とす。断られたものは、決めた日に試し直す */
  async collect(organizationId: string): Promise<void> {
    const rows = await this.transaction.db.invoices.findMany({
      where: { organization_id: organizationId, status: 'open' },
      select: { id: true },
      orderBy: { period_start: 'asc' },
    });
    for (const { id } of rows) {
      try {
        const invoice = (await this.find({ id }))!;
        const state = await this.issue(invoice);
        if (!state || state.status !== 'open') continue;
        const days = daysSince(dateIn(invoice.finalized_at!), billingToday());
        const expected = expectedAttempts(days);
        const next =
          state.attempts < expected ? await this.charge(invoice, state) : state;
        if (next.status === 'open') await this.noteUnpaid(invoice, expected);
      } catch (error) {
        const hold =
          error instanceof InvoiceTotalMismatch
            ? 'total_mismatch'
            : 'provider_refused';
        if (hold === 'provider_refused' && !isGatewayError(error)) throw error;
        this.report(organizationId, id, hold, error);
      }
    }
    await this.markOverdue(organizationId);
  }

  /** 発行する。もう発行してあれば、いまの姿を取り直す。相手がいない環境では null */
  private async issue(invoice: InvoiceRow): Promise<InvoiceState | null> {
    if (invoice.provider_invoice_id) return this.sync(invoice);
    const gateway = this.gateways.current();
    if (!gateway) {
      this.report(invoice.organization_id, invoice.id, 'provider_refused');
      return null;
    }
    const customerId = await this.customers.ensure(
      invoice.organization_id,
      gateway,
    );
    const lines = invoice.invoice_lines.map((line) => ({
      name: line.stores
        ? `${storeNameOf(line.stores)} ${line.name}`
        : line.name,
      amountMinor: Number(line.amount_minor),
      taxRateBp: line.tax_rate_bp,
    }));
    const taxes = allocateTax(lines);
    const state = await gateway.issueInvoice({
      invoiceId: invoice.id,
      customerId,
      currency: invoice.currency,
      issuer: issuerNow(),
      note: noteOf(fromDateColumn(invoice.period_start)),
      lines: lines.map((line, index) => ({ ...line, taxMinor: taxes[index] })),
      totalMinor: Number(invoice.total_minor),
    });
    await this.transaction.db.invoices.update({
      where: { id: invoice.id },
      data: { provider_invoice_id: state.id, updated_at: new Date(Date.now()) },
      select: { id: true },
    });
    return state;
  }

  /**
   * 引き落としのたびに 1 回だけ、支払いが済んでいないことを履歴に残す。カードが未登録で試せないときも同じ回数にする。
   * 会社への通知は、この履歴から送る。
   */
  private async noteUnpaid(
    invoice: InvoiceRow,
    expected: number,
  ): Promise<void> {
    const entry = {
      organizationId: invoice.organization_id,
      action: 'billing.payment_failed',
      targetType: 'invoice',
      targetId: invoice.id,
    };
    await this.transaction.run(async (tx) => {
      // 数えてから書くまでに、同時に動いた別の処理が書かないようにする
      await this.store.lock(tx, entry.organizationId);
      const noted = await tx.audit_logs.count({
        where: {
          organization_id: entry.organizationId,
          action: entry.action,
          target_id: entry.targetId,
        },
      });
      if (noted >= expected) return;
      await this.audit.record(tx, {
        ...entry,
        detail: { month: fromDateColumn(invoice.period_start).slice(0, 7) },
      });
    });
  }

  /** 引き落とす。同じ回の呼び出しが重なっても、鍵が同じなので 1 回 */
  private async charge(
    invoice: InvoiceRow,
    state: InvoiceState,
  ): Promise<InvoiceState> {
    const { payment } = await this.customers.read(invoice.organization_id);
    if (payment.last4 === null) return state;
    const gateway = this.gateways.ofInvoice(state.id);
    const next = await gateway.payInvoice(
      state.id,
      `invoice:${invoice.id}:pay:${state.attempts + 1}`,
    );
    await this.apply(invoice.id, next);
    return next;
  }

  /** 決済会社の «いまの姿» に合わせる */
  async sync(invoice: {
    id: string;
    provider_invoice_id: string | null;
  }): Promise<InvoiceState> {
    const providerId = invoice.provider_invoice_id!;
    const state = await this.gateways
      .ofInvoice(providerId)
      .retrieveInvoice(providerId);
    await this.apply(invoice.id, state);
    return state;
  }

  private async apply(id: string, state: InvoiceState): Promise<void> {
    if (state.status === 'open' || state.status === 'draft') return;
    await this.transaction.run(async (tx) => {
      const { organization_id: organizationId } =
        await tx.invoices.findUniqueOrThrow({
          where: { id },
          select: { organization_id: true },
        });
      // «支払いの遅れ» は未払いの残りを数えて決める。付ける側・外す側・別の請求書の支払いを 1 列に並べる
      await this.store.lock(tx, organizationId);
      const { count } = await tx.invoices.updateMany({
        where: { id, status: 'open' },
        data: {
          status: state.status,
          paid_at:
            state.status === 'paid'
              ? new Date(state.paidMs ?? Date.now())
              : null,
          updated_at: new Date(Date.now()),
        },
      });
      if (count > 0 && !(await hasOverdue(tx, organizationId))) {
        await tx.subscriptions.updateMany({
          where: { organization_id: organizationId, status: 'past_due' },
          data: { status: 'active', updated_at: new Date(Date.now()) },
        });
      }
    });
  }

  private async markOverdue(organizationId: string): Promise<void> {
    if (!(await hasOverdue(this.transaction.db, organizationId))) return;
    await this.transaction.run(async (tx) => {
      // 調べてからここまでに、支払いが済んでいることがある
      await this.store.lock(tx, organizationId);
      if (!(await hasOverdue(tx, organizationId))) return;
      const { count } = await tx.subscriptions.updateMany({
        where: { organization_id: organizationId, status: 'active' },
        data: { status: 'past_due', updated_at: new Date(Date.now()) },
      });
      if (count === 0) return;
      await this.audit.record(tx, {
        organizationId,
        action: 'billing.overdue',
        targetType: 'organization',
        targetId: organizationId,
      });
    });
  }

  // ---- 画面と通知から ----

  /** 店舗が «支払う» を選択した。カードを替えた直後にも呼ぶ */
  async payNow(organizationId: string, invoiceId: string): Promise<void> {
    const invoice = await this.find({
      id: invoiceId,
      organization_id: organizationId,
    });
    if (!invoice) throw notFound('NOT_FOUND');
    if (invoice.status !== 'open') throw conflict('PAYMENT_STATE_CHANGED');
    await askGateway(async () => {
      const state = await this.issue(invoice);
      if (state?.status === 'open') await this.charge(invoice, state);
    });
  }

  /** 未払いの請求書をすべて引き落とす。失敗しても、カードの登録は取り消さない */
  async payAll(organizationId: string): Promise<void> {
    const rows = await this.transaction.db.invoices.findMany({
      where: { organization_id: organizationId, status: 'open' },
      select: { id: true },
      orderBy: { period_start: 'asc' },
    });
    for (const { id } of rows) {
      try {
        await this.payNow(organizationId, id);
      } catch (error) {
        this.report(organizationId, id, 'provider_refused', error);
      }
    }
  }

  /** 決済会社からの通知。中身は信じず、取り直して合わせる */
  async syncByProviderId(providerInvoiceId: string): Promise<void> {
    const invoice = await this.find({
      provider_invoice_id: providerInvoiceId,
    });
    // 発行の途中で届いた・当社の請求書ではない。書き留めたあとの取り直しで合う
    if (invoice) await this.sync(invoice);
  }

  find(
    where:
      | { id: string; organization_id?: string }
      | { provider_invoice_id: string },
    tx: Tx = this.transaction.db,
  ) {
    return tx.invoices.findFirst({
      where: { ...where, status: { not: 'draft' } },
      include: {
        organizations: { select: { name: true, billing_customers: true } },
        invoice_lines: {
          include: { stores: { select: STORE_NAME } },
          orderBy: { sort_order: 'asc' },
        },
      },
    });
  }

  /** ⚠️ 店舗の情報は載せない。運営の画面（/ops/billing）が同じ理由を出す */
  private report(
    organizationId: string,
    invoice: string,
    hold: HoldReason,
    error?: unknown,
  ): void {
    this.logger.error('BillingInvoiceOnHold', 'InvoiceRuns', {
      organizationId,
      invoice,
      hold,
      reason:
        (error as { reason?: string } | undefined)?.reason ??
        (error as Error | undefined)?.name ??
        null,
    });
  }
}

/** 期限を過ぎた未払いの請求書があるか */
const hasOverdue = async (tx: Tx, organizationId: string): Promise<boolean> =>
  (await tx.invoices.count({
    where: {
      organization_id: organizationId,
      status: 'open',
      finalized_at: {
        lt: new Date(Date.now() - PAYMENT_DUE_DAYS * 86_400_000),
      },
    },
  })) > 0;

const monthName = (date: string) =>
  `${Number(date.slice(0, 4))}年${Number(date.slice(5, 7))}月`;
/** 適格請求書の «取引年月日»。毎月の料金と使った分で、対象の月が違う */
export const noteOf = (periodStart: string): string => {
  const period = billingPeriodOf(periodStart);
  return `月額料金: ${monthName(period.start)}分 / 従量料金・来店の還元: ${monthName(previousPeriod(period).start)}分`;
};
