import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../../../shared/prisma/client';
import { BusinessTransaction } from '../../../core/business';
import { AppLoggerService } from '../../../core/logger/logger.service';
import type { ProviderEvent } from './gateway/payment-gateway';
import { PaymentGateways } from './gateway/payment-gateways';
import { PaymentAccounts } from './payment-accounts';
import { PaymentNotices } from './payment-notices';
import { type PaymentRecord, PaymentsStore } from './payments.store';
import { Settlement } from './settlement.service';

export const MAX_EVENT_ATTEMPTS = 5;
/** 決着の付いていない申し立て。これがある間だけ、予約に «申し立て中» を付ける */
const OPEN_DISPUTES = [
  'warning_needs_response',
  'warning_under_review',
  'needs_response',
  'under_review',
];

/**
 * #2197 決済会社からの通知。
 *
 * 【設計】通知は «何かが変わった» という合図としてだけ使い、中身の金額や状態は信じない。
 * 必ず取り直した «いまの姿» で合わせるので、二重でも順番が違っても結果は同じになる。
 * 受け取ったらまず控えを残し、処理に失敗しても 200 を返す（見回りが拾う）。
 */
@Injectable()
export class ProviderEvents {
  private onInvoice: ((id: string) => Promise<void>) | null = null;

  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly gateways: PaymentGateways,
    private readonly store: PaymentsStore,
    private readonly settlement: Settlement,
    private readonly accounts: PaymentAccounts,
    private readonly notices: PaymentNotices,
    private readonly logger: AppLoggerService,
  ) {}

  /** 当社の口座の請求書。請求の側（BillingModule）が起動時に登録する。逆向きに import すると輪になる */
  handleInvoice(work: (id: string) => Promise<void>): void {
    this.onInvoice = work;
  }

  /** 新しい通知なら処理する。もう受け取ったもの・試験と本番の取り違えは、何もしない */
  async receive(event: ProviderEvent): Promise<void> {
    const gateway = this.gateways.forStore({ isDemo: false });
    if (!gateway || event.isLive !== gateway.isLive) return;
    const { count } = await this.transaction.db.provider_events.createMany({
      data: [
        {
          id: event.id,
          type: event.type,
          account_id: event.accountId,
          is_live: event.isLive,
          // 客の情報を残さない。«どれを取り直すか» だけ
          payload: event.about,
          received_at: new Date(Date.now()),
        },
      ],
      skipDuplicates: true,
    });
    if (count > 0) await this.process(event.id);
  }

  async process(id: string): Promise<boolean> {
    const { db } = this.transaction;
    const row = await db.provider_events.update({
      where: { id },
      data: { attempts: { increment: 1 } },
    });
    if (row.processed_at) return true;
    try {
      await this.apply(
        row.account_id,
        row.payload as unknown as ProviderEvent['about'],
      );
      await db.provider_events.update({
        where: { id },
        data: { processed_at: new Date(Date.now()), last_error: null },
        select: { id: true },
      });
      return true;
    } catch (error) {
      const { name } = error as Error;
      const code =
        (error as { reason?: string }).reason ??
        (error as { code?: string }).code ??
        name;
      this.logger.error('ProviderEventFailed', 'ProviderEvents', {
        eventId: id,
        type: row.type,
        attempts: row.attempts,
        code,
      });
      await db.provider_events.update({
        where: { id },
        data: { last_error: code },
        select: { id: true },
      });
      return false;
    }
  }

  private async apply(
    accountId: string | null,
    about: ProviderEvent['about'],
  ): Promise<void> {
    switch (about.kind) {
      case 'account':
        return this.accounts.syncByProviderId(about.id);
      case 'invoice':
        // 店舗の口座の請求書は、当社の請求ではない
        return accountId === null ? this.onInvoice?.(about.id) : undefined;
      case 'setup':
      case 'payment': {
        const payment = await this.find(accountId, about);
        if (payment) await this.settlement.sync(payment.id, about.id);
        return;
      }
      case 'dispute': {
        const payment = await this.find(accountId, {
          kind: 'payment',
          id: about.intentId,
        });
        if (payment) {
          await this.noteDispute(payment, about.id);
        }
        return;
      }
      default:
        return;
    }
  }

  /** 口座と番号の組で探す。ほかの店の口座から来た通知では、番号が同じでも動かさない */
  private async find(
    accountId: string | null,
    about: { kind: 'setup' | 'payment'; id: string },
  ): Promise<PaymentRecord | null> {
    if (!accountId) return null;
    const own = await this.store.find(
      about.kind === 'setup'
        ? { provider_setup_id: about.id }
        : { provider_payment_id: about.id },
    );
    if (own) return own.accountId === accountId ? own : null;
    // 請求がすぐ通ると、こちらが番号を書き留める前に通知が届く。付けておいた目印から引く
    const account = await this.transaction.db.accounts.findFirst({
      where: { provider_account_id: accountId },
      select: { provider: true },
    });
    if (!account) return null;
    const gateway = this.gateways.forStore({ isDemo: false })!;
    const intent = await gateway.retrieve({ accountId, ...about });
    const payment =
      intent.paymentId !== null
        ? await this.store.find({ id: intent.paymentId })
        : null;
    return payment?.accountId === accountId ? payment : null;
  }

  private async noteDispute(payment: PaymentRecord, id: string): Promise<void> {
    const dispute = await this.gateways
      .of(payment.provider)
      .retrieveDispute(payment.accountId, id);
    const columns = {
      amount_minor: dispute.amountMinor,
      status: dispute.status,
      reason: dispute.reason,
      evidence_due_at:
        dispute.evidenceDueMs === null ? null : new Date(dispute.evidenceDueMs),
    };
    await this.transaction.db.disputes.upsert({
      where: { provider_dispute_id: dispute.id },
      create: {
        payment_id: payment.id,
        provider_dispute_id: dispute.id,
        ...columns,
      },
      update: { ...columns, updated_at: new Date(Date.now()) },
      select: { id: true },
    });
    await this.settlement.commit(payment.storeId, async (tx) => {
      const open = await tx.disputes.count({
        where: {
          status: { in: OPEN_DISPUTES },
          payments: { ref_id: payment.reservationId },
        },
      });
      // 予約の状態そのものは動かさない。印だけ
      const announces = [
        await this.settlement.note(tx, payment, { isDisputed: open > 0 }),
      ];
      if (dispute.status.endsWith('needs_response')) {
        announces.push(
          await this.notices.askStore(tx, payment, 'disputed', {
            dueMs: dispute.evidenceDueMs,
          }),
        );
      }
      return announces;
    });
    // 申し立てで返金になった分も、もとの支払いを取り直せば写る
    await this.settlement.sync(payment.id);
  }

  /** 処理に失敗した通知・受け取った直後に落ちた通知をやり直す */
  async retry(limit: number): Promise<number> {
    const now = Date.now();
    const rows = await this.transaction.db.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT id FROM payments.provider_events
        WHERE processed_at IS NULL AND type <> 'mock.object' AND attempts < ${MAX_EVENT_ATTEMPTS}
          AND received_at < ${new Date(now)}::timestamptz - make_interval(mins => (2 ^ attempts)::int)
        ORDER BY received_at LIMIT ${limit}`,
    );
    let done = 0;
    for (const { id } of rows) if (await this.process(id)) done += 1;
    return done;
  }
}
