import { Injectable } from '@nestjs/common';
import { billingPeriodOf } from '@shared/domain/billing';
import {
  BusinessContextService,
  BusinessTransaction,
} from '../../../core/business';
import { AppLoggerService } from '../../../core/logger/logger.service';
import { BillingStore } from './billing.store';
import { billingToday } from './billing-dates';
import { Eligibility } from './eligibility.service';
import { InvoiceRuns } from './invoice-runs.service';
import { VisitCredits } from './visit-credits.service';

/** 使った量として数える 1 件の名前。料金の版の `usage_rates[].item` と同じにする */
export const VOICE_CALL_ITEM = 'voice_call';

/**
 * #2197 利用料の毎日の処理。条件の判定 → 使った量 → 還元 → 請求書 → 引き落とし。
 *
 * 【設計】1 日に何度動かしても、同じ結果になる。1 つの会社でつまずいても、ほかの会社は進める。
 */
@Injectable()
export class BillingJobs {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly context: BusinessContextService,
    private readonly store: BillingStore,
    private readonly eligibility: Eligibility,
    private readonly visits: VisitCredits,
    private readonly invoices: InvoiceRuns,
    private readonly logger: AppLoggerService,
  ) {}

  daily(): Promise<{
    judged: number;
    usage: number;
    credits: number;
    organizations: number;
  }> {
    return this.context.runAs({ kind: 'system', job: 'billing' }, async () => {
      await this.updateContracts();
      const judged = await this.eligibility.judgeAll();
      const usage = await this.importCalls();
      const today = billingToday();
      const organizations = await this.store.billedOrganizations(
        this.transaction.db,
        today,
      );
      let credits = 0;
      let done = 0;
      for (const organizationId of organizations) {
        try {
          const contracts = await this.store.contracts(
            this.transaction.db,
            organizationId,
            billingPeriodOf(today),
          );
          credits += await this.visits.reconcile(organizationId, contracts);
          await this.invoices.run(organizationId);
          done += 1;
        } catch (error) {
          this.logger.error('BillingRunFailed', 'BillingJobs', {
            organizationId,
            name: (error as Error).name,
            code: (error as { code?: string }).code ?? null,
          });
        }
      }
      return { judged, usage, credits, organizations: done };
    });
  }

  /** 無料期間の終わりと、解約の日 */
  private async updateContracts(): Promise<void> {
    const now = new Date(Date.now());
    const { db } = this.transaction;
    await db.subscriptions.updateMany({
      where: { status: { not: 'cancelled' }, cancel_at: { lte: now } },
      data: { status: 'cancelled', updated_at: now },
    });
    await db.subscriptions.updateMany({
      where: {
        status: 'trialing',
        OR: [{ trial_ends_at: null }, { trial_ends_at: { lte: now } }],
      },
      data: { status: 'active', updated_at: now },
    });
  }

  /**
   * 電話の応対の件数。お試し・営業の電話・すぐ切れた電話・当社の不具合で終わった電話は数えない。
   * 通話の番号を鍵にするので、同じ 1 件は 1 回だけ入る。
   */
  private importCalls(): Promise<number> {
    const now = new Date(Date.now());
    return this.transaction.db.$executeRaw`
      INSERT INTO payments.usage_records (store_id, item, quantity, occurred_at, source_key)
      SELECT cal.store_id, ${VOICE_CALL_ITEM}, 1, cal.started_at, 'call:' || cal.id
      FROM voice.calls cal
      JOIN payments.subscriptions sub ON sub.store_id = cal.store_id AND sub.started_at <= cal.started_at
        AND (sub.cancel_at IS NULL OR cal.started_at < sub.cancel_at)
      WHERE cal.channel = 'phone' AND cal.ledger = 'real' AND cal.ended_at IS NOT NULL
        AND cal.outcome IS NOT NULL AND cal.outcome NOT IN ('sales', 'abandoned', 'error')
        AND cal.started_at >= ${now}::timestamptz - interval '70 days'
      ON CONFLICT (source_key) DO NOTHING`;
  }
}
