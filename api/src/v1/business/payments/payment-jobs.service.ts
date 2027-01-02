import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  BusinessContextService,
  BusinessTransaction,
} from '../../../core/business';
import { AppLoggerService } from '../../../core/logger/logger.service';
import { GatewayAccountHiddenError } from './gateway/payment-gateway';
import { PaymentAccounts } from './payment-accounts';
import { PaymentNotices } from './payment-notices';
import {
  heldMinor,
  type PaymentRecord,
  PaymentsStore,
  type ReservationMoney,
  RETRY_AFTER_MS,
  toFacts,
} from './payments.store';
import { ProviderEvents } from './provider-events.service';
import {
  dueFee,
  FEE_CLAIM_MS,
  NO_SHOW_REFUND_AFTER_MS,
  RELEASE_AFTER_LEAVE_MS,
} from './settlement';
import { REJECTED_RETRY_MS, Settlement } from './settlement.service';

const HOUR = 3_600_000;
const BATCH = 200;
/** 来なかった・取り消したあと、これだけ決まっていなければ «決めてください» と知らせる */
const REMIND_AFTER_MS = 12 * HOUR;
/** 終わっていない支払いを、決済会社に聞き直す間隔 */
const RECHECK_MS = HOUR;

/** まだ動くかもしれない支払い */
const WAITING: readonly string[] = [
  'pending',
  'requires_action',
  'processing',
  'authorized',
  'succeeded',
] satisfies PaymentRecord['status'][];

const seconds = (ms: number) =>
  Prisma.sql`make_interval(secs => ${ms / 1000}::float8)`;

/**
 * #2197 お金の見回り。落ちて途中で止まったもの・時刻が来たものを拾う。
 *
 * 【設計】ここは «どれを見直すか» を選ぶだけで、どうするかは Settlement が決める。
 * 1 件でつまずいても、ほかの件は進める。同時に 2 つ走っても、同じ鍵なので二重に請求しない。
 */
@Injectable()
export class PaymentJobs {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly context: BusinessContextService,
    private readonly store: PaymentsStore,
    private readonly settlement: Settlement,
    private readonly events: ProviderEvents,
    private readonly accounts: PaymentAccounts,
    private readonly notices: PaymentNotices,
    private readonly logger: AppLoggerService,
  ) {}

  /** 1 日 1 回。保存期間を過ぎた通知の本文を消す */
  purge(): Promise<{ cleared: number; unprocessed: number }> {
    return this.context.runAs({ kind: 'system', job: 'payment' }, () =>
      this.events.purgePayloads(),
    );
  }

  /** 数分ごと。止まった呼び出しと、日をあけた試し直し */
  tick(): Promise<{ events: number; settled: number }> {
    return this.context.runAs({ kind: 'system', job: 'payment' }, async () => {
      const events = await this.events.retry(BATCH);
      const now = new Date(Date.now());
      const rows = await this.transaction.db.$queryRaw<
        { id: string; ref_id: string }[]
      >`
        SELECT o.id, p.ref_id FROM payments.operations o
        JOIN payments.payments p ON p.id = o.payment_id
        WHERE o.status IN ('queued', 'sent') AND o.next_attempt_at <= ${now}
          AND p.purpose NOT IN ('invoice', 'ad_campaign')
        ORDER BY o.next_attempt_at LIMIT ${BATCH}`;
      let settled = 0;
      const failed = new Set<string>();
      for (const reservationId of new Set(rows.map((row) => row.ref_id))) {
        if (await this.recheck(reservationId)) settled += 1;
        else failed.add(reservationId);
      }
      // 見直しても残ったもの。もう要らなくなった呼び出しなので、次から拾わない（見直せなかったものは残す）
      const reviewed = rows.filter((row) => !failed.has(row.ref_id));
      await this.transaction.db.$executeRaw`
        UPDATE payments.operations o SET status = 'done', updated_at = ${now}
        FROM payments.payments p
        WHERE p.id = o.payment_id AND o.id = ANY(${reviewed.map((row) => row.id)}::uuid[])
          AND o.status = 'sent' AND o.next_attempt_at <= ${now}
          AND o.updated_at < ${now}::timestamptz - interval '1 day'`;
      // つまずいたものは列の後ろへ回す。先頭に残すと、BATCH 件たまったときに、ほかの予約の続きが止まる
      await this.transaction.db.operations.updateMany({
        where: {
          id: {
            in: rows
              .filter((row) => failed.has(row.ref_id))
              .map((row) => row.id),
          },
          status: { in: ['queued', 'sent'] },
          next_attempt_at: { lte: now },
        },
        data: { next_attempt_at: new Date(now.getTime() + RETRY_AFTER_MS) },
      });
      return { events, settled };
    });
  }

  /** 1 時間ごと。期限・カードを外す時刻・押し忘れ・突き合わせ・申し立てと口座の状態 */
  hourly(): Promise<{ settled: number; reminded: number; accounts: number }> {
    return this.context.runAs({ kind: 'system', job: 'payment' }, async () => {
      let settled = 0;
      for (const id of await this.findDue()) {
        if (await this.recheck(id)) settled += 1;
      }
      await this.events.recheckDisputes(BATCH);
      return {
        settled,
        reminded: await this.remind(),
        accounts: await this.syncAccounts(),
      };
    });
  }

  private async recheck(reservationId: string): Promise<boolean> {
    let money: ReservationMoney | null = null;
    const errors: unknown[] = [];
    try {
      money = await this.store.load(reservationId);
      // 前の支払いと、全額を返した支払いは、口座が使えなくても、いまの支払いの続きを止めない
      const current = [money?.main, money?.fee].flatMap((row) =>
        row && !(row.status === 'succeeded' && heldMinor(row) <= 0)
          ? row.id
          : [],
      );
      const review = async (id: string, work: () => Promise<unknown>) => {
        try {
          await work();
        } catch (error) {
          if (current.includes(id)) throw error;
          errors.push(error);
        }
      };
      for (const payment of money?.payments ?? []) {
        await review(payment.id, () => this.settlement.resumeRefunds(payment));
      }
      for (const id of await this.findStale(money)) {
        await review(id, () => this.settlement.refresh(id));
      }
      await this.settlement.settle(reservationId);
    } catch (error) {
      errors.push(error);
    }
    for (const error of errors) {
      this.logFailure('PaymentRecheckFailed', reservationId, error);
    }
    if (money && errors.some((e) => e instanceof GatewayAccountHiddenError)) {
      await this.askToReconnect(money);
    }
    return errors.length === 0;
  }

  /** 知らせを置けなくても、ほかの予約の見回りを止めない。次の見回りでもう一度置く */
  private async askToReconnect(money: ReservationMoney): Promise<void> {
    try {
      await this.settlement.askToReconnect(money);
    } catch (error) {
      this.logFailure(
        'PaymentReconnectNoticeFailed',
        money.reservationId,
        error,
      );
    }
  }

  private logFailure(event: string, reservationId: string, error: unknown) {
    this.logger.error(event, 'PaymentJobs', {
      reservationId,
      name: (error as Error).name,
      code: (error as { reason?: string }).reason ?? null,
    });
  }

  /** «いまの姿» を取り直す支払い。いま効いているものに加えて、返金の結果を待っている前の支払いも見る */
  private async findStale(money: ReservationMoney | null): Promise<string[]> {
    if (!money) return [];
    const { main, fee, payments } = money;
    const isOld = (row: PaymentRecord) =>
      row.intentId !== null && Date.now() - row.updatedMs > RECHECK_MS / 2;
    const waiting = [main, fee].find(
      (row) => row && isOld(row) && WAITING.includes(row.status),
    );
    const refunding = await this.store.withPendingRefunds(
      payments.filter(isOld).map((row) => row.id),
    );
    return [...new Set([...(waiting ? [waiting.id] : []), ...refunding])];
  }

  private async findDue(): Promise<string[]> {
    const now = Prisma.sql`${new Date(Date.now())}::timestamptz`;
    const rows = await this.transaction.db.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT r.id FROM payments.payments p JOIN booking.reservations r ON r.id = p.ref_id
      WHERE p.purpose NOT IN ('invoice', 'ad_campaign') AND (
        (p.status IN ('pending', 'requires_action') AND p.link_expires_at <= ${now})
        OR (p.status IN ('pending', 'requires_action', 'processing', 'authorized')
          AND (p.provider_payment_id IS NOT NULL OR p.provider_setup_id IS NOT NULL)
          AND p.updated_at <= ${now} - ${seconds(RECHECK_MS)})
        OR (p.status = 'card_saved' AND r.status = 'left' AND r.left_at <= ${now} - ${seconds(RELEASE_AFTER_LEAVE_MS)})
        OR (p.status = 'card_saved' AND r.status IN ('cancelled', 'deleted'))
        OR (p.status = 'card_saved' AND r.status = 'no_show')
        -- 受け付けられた返金が、客に戻ったか・後から断られたか（#2399）
        OR (p.updated_at <= ${now} - ${seconds(RECHECK_MS)}
          AND EXISTS (SELECT 1 FROM payments.refunds f WHERE f.payment_id = p.id AND f.status = 'pending'))
        -- 前払いの返金。取り消した予約は、来店の日を待たずに頼み直す
        OR (p.status = 'succeeded' AND p.purpose <> 'cancellation_fee' AND p.captured_minor > p.refunded_minor
          AND ((r.status = 'no_show' AND r.start_at <= ${now} - ${seconds(NO_SHOW_REFUND_AFTER_MS)})
            OR (r.status IN ('cancelled', 'deleted') AND p.updated_at <= ${now} - ${seconds(REJECTED_RETRY_MS)}))
          AND r.start_at > ${now} - ${seconds(FEE_CLAIM_MS)})
        -- 戻した予約に、カードの登録をまだ頼めていない（口座が使えなかった）
        OR (p.purpose <> 'cancellation_fee' AND r.status IN ('confirmed', 'requested') AND r.start_at > ${now}
          AND (p.status = 'released' OR (p.status = 'succeeded' AND p.refunded_minor >= p.captured_minor))
          AND NOT EXISTS (SELECT 1 FROM payments.payments n WHERE n.ref_id = p.ref_id
            AND n.purpose NOT IN ('cancellation_fee', 'invoice', 'ad_campaign') AND n.created_at > p.created_at)))
      LIMIT 2000`;
    return rows.map((row) => row.id);
  }

  /** «来なかった»«取り消した» のあと、請求するかどうかを決め忘れている予約 */
  private async remind(): Promise<number> {
    const now = Prisma.sql`${new Date(Date.now())}::timestamptz`;
    const rows = await this.transaction.db.$queryRaw<{ id: string }[]>`
      SELECT r.id FROM booking.reservations r
      WHERE r.payment_status = 'fee_pending'
        AND COALESCE(r.cancelled_at, r.start_at) <= ${now} - ${seconds(REMIND_AFTER_MS)}
        AND r.start_at > ${now} - ${seconds(FEE_CLAIM_MS)}
        AND NOT EXISTS (SELECT 1 FROM payments.payments p WHERE p.ref_id = r.id AND p.purpose = 'cancellation_fee'
          AND p.status IN ('pending', 'requires_action', 'processing', 'succeeded'))
        AND NOT EXISTS (SELECT 1 FROM booking.inbox_items i WHERE i.reservation_id = r.id AND i.kind = 'payment'
          AND i.payload ->> 'code' = 'fee_decision')
      LIMIT ${BATCH}`;
    for (const { storeId, reservationId } of await this.store.loadMany(
      rows.map((row) => row.id),
    )) {
      await this.settlement.commit(storeId, async (tx) => {
        // 探してから置くまでの間に、店が請求・免除していることがある
        const money = await this.store.load(reservationId, tx);
        if (!money || !isUndecided(money)) return null;
        const due = dueFee(toFacts(money, Date.now()));
        return [
          await this.notices.askStore(tx, money, 'fee_decision', {
            amountMinor: due?.feeMinor ?? 0,
            currency: money.main?.currency ?? 'JPY',
            untilMs: money.reservation.startMs + FEE_CLAIM_MS,
          }),
        ];
      });
    }
    return rows.length;
  }

  private async syncAccounts(): Promise<number> {
    const rows = await this.transaction.db.accounts.findMany({
      where: {
        OR: [
          { synced_at: null },
          { synced_at: { lt: new Date(Date.now() - 24 * HOUR) } },
        ],
      },
      // 最後に試した順。取り直せた時刻の順では、失敗が BATCH 件たまると後ろへ進まない
      orderBy: { updated_at: 'asc' },
      take: BATCH,
    });
    let count = 0;
    for (const row of rows) {
      try {
        await this.accounts.sync(row);
        count += 1;
      } catch (error) {
        this.logger.error('PaymentAccountSyncFailed', 'PaymentJobs', {
          accountRowId: row.id,
          name: (error as Error).name,
        });
        await this.transaction.db.accounts.updateMany({
          where: { id: row.id },
          data: { updated_at: new Date(Date.now()) },
        });
      }
    }
    return count;
  }
}

/** 請求するかどうかを、まだ誰も決めていない */
const isUndecided = ({ reservation, fee }: ReservationMoney) =>
  reservation.paymentStatus === 'fee_pending' &&
  !['pending', 'requires_action', 'processing', 'succeeded'].includes(
    fee?.status ?? '',
  );
