import { Injectable } from '@nestjs/common';
import type { HoldReason } from '@shared/contracts/billing';
import {
  type BillingPeriod,
  draftInvoice,
  type InvoiceDraft,
  PlanError,
  type StoreBillingInput,
} from '@shared/domain/billing';
import { addDays } from '@shared/domain/serviceDate';
import type { Tx } from '../../../core/business';
import { toDateColumn } from '../stores/store-values';
import { BillingStore, type Contract } from './billing.store';
import { billingToday, previousPeriod } from './billing-dates';

/** 発行できる 1 枚か、発行を止める理由 */
export type DraftResult =
  | { draft: InvoiceDraft; hold: null }
  | { draft: InvoiceDraft | null; hold: HoldReason };

/** 調整の行の、請求書に載せる名前。計算の側は行の種類だけを決める */
export const ADJUSTMENT_NAME = '調整額';

/** #2197 1 か月の請求書を組み立てる。確定するまで、毎日ここから作り直す */
@Injectable()
export class InvoiceDrafts {
  constructor(private readonly store: BillingStore) {}

  /** `extra` は見込みの表示に使う（確定前の還元を足す） */
  async build(
    tx: Tx,
    contracts: readonly Contract[],
    period: BillingPeriod,
    extra?: (input: StoreBillingInput) => StoreBillingInput,
  ): Promise<DraftResult> {
    try {
      const inputs = await this.store.inputs(
        tx,
        contracts,
        period,
        billingToday(),
      );
      const draft = draftInvoice(
        extra ? inputs.map(extra) : inputs,
        period,
        inputs[0]?.plan.currency ?? 'JPY',
        await this.store.taxRates(tx),
        addDays(previousPeriod(period).end, -1),
      );
      draft.lines = draft.lines.map((line) =>
        line.rule === 'adjustment' ? { ...line, name: ADJUSTMENT_NAME } : line,
      );
      const bills = draft.stores.map((row) => row.bill);
      // 単価の無い使用量・引く先の無い調整を、黙って捨てない
      if (bills.some((bill) => bill.unpricedItems.length > 0)) {
        return { draft, hold: 'unpriced_usage' };
      }
      if (bills.some((bill) => bill.unusedAdjustmentMinor > 0)) {
        return { draft, hold: 'unused_adjustment' };
      }
      return { draft, hold: null };
    } catch (error) {
      const hold = holdOf(error);
      if (hold === null) throw error;
      return { draft: null, hold };
    }
  }

  /** 明細を入れ替える。確定の後には呼ばない */
  async save(tx: Tx, invoiceId: string, draft: InvoiceDraft): Promise<void> {
    await tx.invoice_lines.deleteMany({ where: { invoice_id: invoiceId } });
    await tx.invoice_lines.createMany({
      data: draft.lines.map((line) => ({
        invoice_id: invoiceId,
        store_id: line.storeId,
        subscription_id: line.subscriptionId,
        item: line.item,
        rule: line.rule,
        name: line.name,
        quantity: line.quantity,
        unit_milli: line.unitMilli,
        amount_minor: line.amountMinor,
        tax_rate_bp: line.taxRateBp,
        sort_order: line.sortOrder,
      })),
    });
    await tx.invoices.update({
      where: { id: invoiceId },
      data: {
        currency: draft.currency,
        subtotal_minor: draft.subtotalMinor,
        tax_minor: draft.taxMinor,
        total_minor: draft.totalMinor,
        updated_at: new Date(Date.now()),
      },
      select: { id: true },
    });
  }

  /** この月の請求書の行。無ければ作る */
  async open(
    tx: Tx,
    organizationId: string,
    period: BillingPeriod,
  ): Promise<{ id: string; status: string }> {
    const key = {
      organization_id: organizationId,
      period_start: toDateColumn(period.start),
    };
    return tx.invoices.upsert({
      where: { organization_id_period_start: key },
      create: {
        ...key,
        period_end: toDateColumn(period.end),
        status: 'draft',
      },
      update: {},
      select: { id: true, status: true },
    });
  }
}

/** 料金の版・税率の誤りは、直すまで発行を止める。ほかの例外は、やり直せば通りうるので投げ直す */
function holdOf(error: unknown): HoldReason | null {
  if (error instanceof PlanError) return 'plan_invalid';
  const { message } = error as Error;
  if (message.startsWith('CURRENCY_MISMATCH')) return 'currency_mismatch';
  if (message.startsWith('TAX_RATE_MISSING')) return 'tax_rate_missing';
  return null;
}
