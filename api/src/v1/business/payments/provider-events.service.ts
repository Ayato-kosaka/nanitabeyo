import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../../core/business';
import { AppLoggerService } from '../../../core/logger/logger.service';
import {
  type GatewayDispute,
  GatewayUnavailableError,
  type ProviderEvent,
} from './gateway/payment-gateway';
import { PaymentGateways } from './gateway/payment-gateways';
import { PaymentAccounts } from './payment-accounts';
import { PaymentNotices } from './payment-notices';
import { MAX_TRIES, type PaymentRecord, PaymentsStore } from './payments.store';
import { Settlement } from './settlement.service';

/** 続けてやり直す回数。この後は 1 日 1 回、対象の «いまの姿» を取り直す */
const QUICK_ATTEMPTS = 5;
/** 1 日 1 回のやり直しも終える回数。30 日たっても処理できなければ、あきらめる */
const MAX_ATTEMPTS = QUICK_ATTEMPTS + 30;
/** 処理を終えた通知の本文を残す日数 */
const KEEP_PAYLOAD_DAYS = 90;
/** 1 回に本文を消す件数。残りは次の日に消す */
const PURGE_BATCH = 20_000;
/** 決着の付いていない申し立てを、取り直す間隔 */
const DISPUTE_RECHECK_MS = 24 * 3_600_000;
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
      if (row.attempts >= MAX_ATTEMPTS) {
        // もう自動では合わない。対象の支払いを、人が調べる
        this.logger.error('ProviderEventAbandoned', 'ProviderEvents', {
          eventId: id,
          type: row.type,
          code,
        });
      }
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
          await this.noteDispute(payment, about.id, { isRecheck: false });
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

  /**
   * 申し立ての «いまの姿» を写す。読んでから書くまでに別の処理が直していたら、取り直してからもう一度書く
   * （終わった申し立てを、古い姿で «回答が必要» に戻さない）。
   */
  private async noteDispute(
    payment: PaymentRecord,
    id: string,
    { isRecheck }: { isRecheck: boolean },
  ): Promise<void> {
    for (let count = 0; count < MAX_TRIES; count++) {
      const known = await this.findDispute(this.transaction.db, id);
      const dispute = await this.gateways
        .of(payment.provider)
        .retrieveDispute(payment.accountId, id);
      const isWritten = await this.settlement.commit(
        payment.storeId,
        async (tx) => {
          if (!(await this.writeDispute(tx, payment, dispute, known))) {
            return null;
          }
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
          // 毎日の取り直しでは、店が片付けた知らせをもう一度置かない
          const isNews = !isRecheck || known?.status !== dispute.status;
          if (
            !(await this.store.hasDisputeToAnswer(payment.reservationId, tx))
          ) {
            announces.push(await this.notices.lower(tx, payment, 'disputed'));
          }
          if (isNews && dispute.status.endsWith('needs_response')) {
            announces.push(
              await this.notices.askStore(tx, payment, 'disputed', {
                dueMs: dispute.evidenceDueMs,
              }),
            );
          }
          return announces;
        },
      );
      if (!isWritten) continue;
      // 申し立てで返金になった分も、もとの支払いを取り直せば写る
      await this.settlement.sync(payment.id);
      return;
    }
    throw new GatewayUnavailableError('ROW_BUSY');
  }

  private findDispute(tx: Tx, id: string) {
    return tx.disputes.findUnique({
      where: { provider_dispute_id: id },
      select: { status: true, updated_at: true },
    });
  }

  /** 店の行を握ってから呼ぶ。`known` を読んだときから誰かが書いていたら false。版は updated_at で見る */
  private async writeDispute(
    tx: Tx,
    payment: PaymentRecord,
    dispute: GatewayDispute,
    known: { updated_at: Date } | null,
  ): Promise<boolean> {
    const latest = await this.findDispute(tx, dispute.id);
    const before = known?.updated_at.getTime() ?? 0;
    if ((latest?.updated_at.getTime() ?? 0) !== before) return false;
    const columns = {
      amount_minor: dispute.amountMinor,
      status: dispute.status,
      reason: dispute.reason,
      evidence_due_at:
        dispute.evidenceDueMs === null ? null : new Date(dispute.evidenceDueMs),
      // 同じ瞬間に 2 回書いても、版が必ず変わるようにする
      updated_at: new Date(Math.max(Date.now(), before + 1)),
    };
    if (latest) {
      await tx.disputes.update({
        where: { provider_dispute_id: dispute.id },
        data: columns,
        select: { id: true },
      });
      return true;
    }
    const { count } = await tx.disputes.createMany({
      data: [
        {
          payment_id: payment.id,
          provider_dispute_id: dispute.id,
          ...columns,
        },
      ],
      skipDuplicates: true,
    });
    return count === 1;
  }

  /**
   * 決着の付いていない申し立てを、1 日 1 回取り直す。通知を受け損ねても «申し立て中» のまま残さない。
   * 失敗したものも 1 日おく。古い順に選ぶので、時刻を動かさないと、失敗が `limit` 件たまったときに後ろへ進まない
   */
  async recheckDisputes(limit: number): Promise<void> {
    const rows = await this.transaction.db.disputes.findMany({
      where: {
        status: { in: OPEN_DISPUTES },
        updated_at: { lt: new Date(Date.now() - DISPUTE_RECHECK_MS) },
      },
      select: {
        provider_dispute_id: true,
        payment_id: true,
        updated_at: true,
      },
      orderBy: { updated_at: 'asc' },
      take: limit,
    });
    for (const row of rows) {
      try {
        const payment = await this.store.find({ id: row.payment_id });
        await this.noteDispute(payment!, row.provider_dispute_id, {
          isRecheck: true,
        });
      } catch (error) {
        this.logger.error('DisputeRecheckFailed', 'ProviderEvents', {
          paymentId: row.payment_id,
          name: (error as Error).name,
          code: (error as { reason?: string }).reason ?? null,
        });
        await this.transaction.db.disputes.updateMany({
          where: {
            provider_dispute_id: row.provider_dispute_id,
            updated_at: row.updated_at,
          },
          data: { updated_at: new Date(Date.now()) },
        });
      }
    }
  }

  /**
   * 処理に失敗した通知・受け取った直後に落ちた通知をやり直す。続けて失敗したものも、1 日 1 回は調べ直す
   * （やめてしまうと、断られた返金が «返金済み» のまま残る。#2399）
   */
  async retry(limit: number): Promise<number> {
    const now = Date.now();
    const rows = await this.transaction.db.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT id FROM payments.provider_events
        WHERE processed_at IS NULL AND type <> 'mock.object' AND attempts < ${MAX_ATTEMPTS}
          AND received_at < ${new Date(now)}::timestamptz - CASE WHEN attempts < ${QUICK_ATTEMPTS}
            THEN make_interval(mins => (2 ^ attempts)::int)
            ELSE make_interval(days => attempts - ${QUICK_ATTEMPTS} + 1) END
        ORDER BY received_at LIMIT ${limit}`,
    );
    let done = 0;
    for (const { id } of rows) if (await this.process(id)) done += 1;
    return done;
  }

  /**
   * #2361 保存期間を過ぎた本文を消す。
   *
   * 【設計】行は消さない。通知の番号が残るので、同じ通知が再び届いても 2 回処理しない。
   * 処理できていない通知は、調べるために本文を残し、件数だけを知らせる。
   * `mock.object` は通知ではなく、お試しの決済の状態（FakeGateway）なので触らない。
   */
  async purgePayloads(): Promise<{ cleared: number; unprocessed: number }> {
    const { db } = this.transaction;
    const before = new Date(Date.now() - KEEP_PAYLOAD_DAYS * 24 * 3_600_000);
    const cleared = await db.$executeRaw`
      UPDATE payments.provider_events SET payload = NULL WHERE id IN (
        SELECT id FROM payments.provider_events
        WHERE processed_at IS NOT NULL AND payload IS NOT NULL
          AND type <> 'mock.object' AND received_at < ${before}
        LIMIT ${PURGE_BATCH})`;
    const unprocessed = await db.provider_events.count({
      where: {
        processed_at: null,
        type: { not: 'mock.object' },
        received_at: { lt: before },
      },
    });
    if (unprocessed > 0) {
      this.logger.warn('ProviderEventsUnprocessed', 'ProviderEvents', {
        count: unprocessed,
        olderThanDays: KEEP_PAYLOAD_DAYS,
      });
    }
    return { cleared, unprocessed };
  }
}
