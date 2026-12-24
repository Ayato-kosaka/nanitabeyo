import { Injectable } from '@nestjs/common';
import type {
  FeeActionInput,
  PaymentActions,
  PaymentList,
  paymentListInput,
  PaymentRow,
  RefundInput,
  ReservationPaymentDetail,
} from '@shared/contracts/payments';
import type { z } from 'zod';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  AuditService,
  BusinessContextService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  unprocessable,
} from '../../../core/business';
import { LedgerRepository } from '../../../core/ledger';
import { AppLoggerService } from '../../../core/logger/logger.service';
import { askGateway, isGatewayError } from './gateway/ask-gateway';
import {
  GatewayRejectedError,
  GatewayUnavailableError,
} from './gateway/payment-gateway';
import { PaymentGateways } from './gateway/payment-gateways';
import { PaymentAccounts } from './payment-accounts';
import { payUrl } from './payment-notices';
import {
  type PaymentRecord,
  PaymentsStore,
  type ReservationMoney,
  toFacts,
  WAIVED,
} from './payments.store';
import { dueFee, FEE_CLAIM_MS, MIN_CHARGE_MINOR } from './settlement';
import { claimEndMs, Settlement } from './settlement.service';

const LIVE_FEE = ['pending', 'requires_action', 'processing', 'succeeded'];

/** #2197 店の人が見る «この予約のお金» と、請求・免除・返金 */
@Injectable()
export class ReservationPayments {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly context: BusinessContextService,
    private readonly store: PaymentsStore,
    private readonly ledger: LedgerRepository,
    private readonly settlement: Settlement,
    private readonly accounts: PaymentAccounts,
    private readonly gateways: PaymentGateways,
    private readonly audit: AuditService,
    private readonly logger: AppLoggerService,
  ) {}

  async detail(
    store: StoreContext,
    reservationId: string,
  ): Promise<ReservationPaymentDetail> {
    return this.view(await this.get(store, reservationId));
  }

  async list(
    store: StoreContext,
    input: z.output<typeof paymentListInput>,
  ): Promise<PaymentList> {
    const { db } = this.transaction;
    const after = readCursor(input.cursor);
    const isTodo = todoSql(new Date(Date.now()));
    const where = Prisma.sql`r.store_id = ${store.storeId}::uuid
      AND EXISTS (SELECT 1 FROM payments.payments p WHERE p.ref_id = r.id AND p.purpose NOT IN ('invoice', 'ad_campaign'))
      AND r.status <> 'hold'`;
    const [rows, [count]] = await Promise.all([
      db.$queryRaw<{ id: string; start_at: Date }[]>`
        SELECT r.id, r.start_at FROM booking.reservations r
        WHERE ${where}
          ${input.view === 'todo' ? Prisma.sql`AND ${isTodo}` : Prisma.empty}
          ${after ? Prisma.sql`AND (r.start_at, r.id) < (${after.at}, ${after.id}::uuid)` : Prisma.empty}
        ORDER BY r.start_at DESC, r.id DESC LIMIT ${input.limit + 1}`,
      db.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count FROM booking.reservations r WHERE ${where} AND ${isTodo}`,
    ]);
    const page = rows.slice(0, input.limit);
    const found = await this.store.loadMany(page.map((row) => row.id));
    const last = page.at(-1);
    return {
      items: page.flatMap((row) => {
        const money = found.find((item) => item.reservationId === row.id);
        return money ? [toListItem(money)] : [];
      }),
      nextCursor:
        rows.length > input.limit && last
          ? `${last.start_at.getTime()}_${last.id}`
          : null,
      todoCount: count.count,
      isMock: this.gateways.forStore(store)?.provider === 'mock',
    };
  }

  async actOnFee(
    store: StoreContext,
    reservationId: string,
    input: FeeActionInput,
  ): Promise<ReservationPaymentDetail> {
    const money = await this.get(store, reservationId);
    if (input.action === 'charge') {
      await this.charge(store, money, input.amountMinor!, input.reason);
    } else {
      await this.waive(store, money, input.reason);
    }
    await this.settleAfter(reservationId);
    return this.detail(store, reservationId);
  }

  private async charge(
    store: StoreContext,
    money: ReservationMoney,
    amountMinor: number,
    reason: string | null,
  ): Promise<void> {
    const due = dueFee(toFacts(money, Date.now()));
    if (money.main?.status !== 'card_saved' || !due || due.feeMinor === 0) {
      throw conflict('PAYMENT_STATE_CHANGED');
    }
    // 同意の文に書いた日数と額を越えて請求しない
    if (Date.now() > claimEndMs(money))
      throw unprocessable('FEE_CLAIM_EXPIRED');
    if (amountMinor < MIN_CHARGE_MINOR || amountMinor > due.feeMinor) {
      throw unprocessable('AMOUNT_OUT_OF_RANGE', undefined, {
        minMinor: MIN_CHARGE_MINOR,
        maxMinor: due.feeMinor,
      });
    }
    const account = await this.accounts.forStore(store.storeId);
    if (!account?.canCharge) throw conflict('PAYMENT_ACCOUNT_NOT_READY');
    const fee = await this.settlement.createFee(money, amountMinor, {
      requestedBy: this.userId(),
      reason,
    });
    // ほかの人が先に押した・もう済んでいる
    if (!fee) throw conflict('PAYMENT_IN_PROGRESS');
    await this.transaction.run((tx) =>
      this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'cancellation_fee.charge_requested',
        targetType: 'reservation',
        targetId: money.reservationId,
        detail: { paymentId: fee.id, amountMinor, dueMinor: due.feeMinor },
      }),
    );
    try {
      await this.settlement.chargeFee(fee, money);
    } catch (error) {
      if (!(error instanceof GatewayUnavailableError)) throw error;
      // 通ったかどうか分からない。請求中のまま見せ、見回りが同じ鍵で確かめる
      this.logger.warn('FeeChargeUnknown', 'ReservationPayments', {
        paymentId: fee.id,
        reason: error.reason,
      });
    }
  }

  private async waive(
    store: StoreContext,
    money: ReservationMoney,
    reason: string | null,
  ): Promise<void> {
    const due = dueFee(toFacts(money, Date.now()));
    if (money.main?.status !== 'card_saved' || !due || due.feeMinor === 0) {
      throw conflict('PAYMENT_STATE_CHANGED');
    }
    let { fee } = money;
    if (fee && ['succeeded', 'processing'].includes(fee.status)) {
      throw conflict('PAYMENT_IN_PROGRESS');
    }
    if (fee && ['cancelled', 'failed'].includes(fee.status)) fee = null;
    fee ??= await this.settlement.createFee(money, due.feeMinor, {
      requestedBy: this.userId(),
      reason,
    });
    if (!fee) throw conflict('PAYMENT_IN_PROGRESS');
    // 客に送ったリンクが生きていると、免除したあとに払えてしまう
    const open = fee;
    if (!(await askGateway(() => this.settlement.stopFee(open)))) {
      throw conflict('PAYMENT_IN_PROGRESS');
    }
    await this.transaction.run(async (tx) => {
      const latest = (await this.store.find({ id: fee.id }, tx))!;
      const isWritten = await this.store.update(tx, latest, {
        status: 'cancelled',
        failure_code: WAIVED,
        terms_snapshot: {
          ...(latest.terms as Prisma.InputJsonObject),
          waived_by: this.userId(),
          waived_reason: reason,
        },
      });
      if (!isWritten) throw conflict('PAYMENT_IN_PROGRESS');
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'cancellation_fee.waived',
        targetType: 'reservation',
        targetId: money.reservationId,
        detail: { paymentId: fee.id, dueMinor: due.feeMinor },
      });
    });
  }

  /** 決まりとは別に、店が選んで返す。同じ id の 2 回目は 1 回目の結果を返す */
  async refund(
    store: StoreContext,
    paymentId: string,
    input: RefundInput,
  ): Promise<ReservationPaymentDetail> {
    const found = await this.store.find({
      id: paymentId,
      store_id: store.storeId,
    });
    if (!found) throw notFound('NOT_FOUND');
    const money = await this.get(store, found.reservationId);
    const key = `manual:${input.id}`;
    const isNew = await this.transaction.run(async (tx) => {
      // 2 人が同時に返しても、合わせて受け取った額を越えない
      await this.ledger.lockStore(tx, store.storeId);
      const same = await tx.refunds.findUnique({
        where: { id: input.id },
        select: { payment_id: true, amount_minor: true },
      });
      if (same) {
        const isSame =
          same.payment_id === paymentId &&
          Number(same.amount_minor) === input.amountMinor;
        if (!isSame) throw conflict('PAYMENT_STATE_CHANGED');
        return false;
      }
      const latest = (await this.store.find({ id: paymentId }, tx))!;
      const waiting = await tx.refunds.aggregate({
        where: {
          payment_id: paymentId,
          status: 'pending',
          provider_refund_id: null,
        },
        _sum: { amount_minor: true },
      });
      const maxMinor =
        latest.capturedMinor -
        latest.refundedMinor -
        Number(waiting._sum.amount_minor ?? 0);
      if (latest.status !== 'succeeded' || maxMinor <= 0) {
        throw conflict('PAYMENT_STATE_CHANGED');
      }
      if (input.amountMinor > maxMinor) {
        throw unprocessable('AMOUNT_OUT_OF_RANGE', undefined, {
          minMinor: 1,
          maxMinor,
        });
      }
      await tx.refunds.create({
        data: {
          id: input.id,
          payment_id: paymentId,
          idempotency_key: key,
          amount_minor: input.amountMinor,
          status: 'pending',
          reason: input.reason,
          requested_by: this.userId(),
        },
        select: { id: true },
      });
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'payment.refund_requested',
        targetType: 'reservation',
        targetId: money.reservationId,
        detail: {
          paymentId,
          refundId: input.id,
          amountMinor: input.amountMinor,
          reason: input.reason,
        },
      });
      return true;
    });
    if (isNew) await this.send(found, input);
    await this.settleAfter(money.reservationId);
    return this.detail(store, money.reservationId);
  }

  private async send(
    payment: PaymentRecord,
    input: RefundInput,
  ): Promise<void> {
    const key = `pay_${payment.id}:refund:${input.id}`;
    await this.store.noteOperation(payment.id, 'refund', key, {
      amountMinor: input.amountMinor,
      requestedBy: this.userId(),
    });
    try {
      await this.settlement.refund(payment, {
        refundId: input.id,
        amountMinor: input.amountMinor,
        idempotencyKey: key,
      });
      await this.store.finishOperation(key, { status: 'done' });
    } catch (error) {
      // つながらなかっただけなら、見回りが同じ鍵で送り直す
      if (!(error instanceof GatewayRejectedError)) {
        if (error instanceof GatewayUnavailableError) return;
        throw error;
      }
      await this.store.finishOperation(key, {
        status: 'failed',
        code: error.reason,
      });
      await this.transaction.db.refunds.update({
        where: { id: input.id },
        data: { status: 'failed', updated_at: new Date(Date.now()) },
        select: { id: true },
      });
    }
  }

  /** 押したことはもう残っている。続き（カードを外すなど）で相手につながらなくても、失敗とは返さない */
  private async settleAfter(reservationId: string): Promise<void> {
    try {
      await this.settlement.settle(reservationId);
    } catch (error) {
      if (!isGatewayError(error)) throw error;
      this.logger.warn('SettleLater', 'ReservationPayments', {
        reservationId,
        reason: error.reason,
      });
    }
  }

  private async get(
    store: StoreContext,
    reservationId: string,
  ): Promise<ReservationMoney> {
    const money = await this.store.load(reservationId);
    if (money?.storeId !== store.storeId) throw notFound('NOT_FOUND');
    return money;
  }

  private async view(
    money: ReservationMoney,
  ): Promise<ReservationPaymentDetail> {
    const { db } = this.transaction;
    const ids = money.payments.map((payment) => payment.id);
    const [refunds, disputes] = await Promise.all([
      db.refunds.findMany({
        where: { payment_id: { in: ids } },
        orderBy: { created_at: 'asc' },
      }),
      db.disputes.findMany({
        where: { payment_id: { in: ids } },
        orderBy: { created_at: 'asc' },
      }),
    ]);
    const { main, fee, terms, reservation } = money;
    const facts = toFacts(money, Date.now());
    const shown = main?.terms.shown_text;
    return {
      reservationId: money.reservationId,
      reservationStatus: reservation.status,
      paymentStatus: reservation.paymentStatus,
      isDisputed: money.isDisputed,
      kind: terms?.kind ?? null,
      agreed:
        main && terms && main.agreedMs !== null && typeof shown === 'string'
          ? {
              atMs: main.agreedMs,
              lines: shown.split('\n'),
              maxFeeMinor: terms.maxFeeMinor,
              currency: terms.currency,
            }
          : null,
      fee: main && hadMoney(main) ? dueFee(facts) : null,
      main: main && toRow(main),
      feePayment: fee && toRow(fee),
      refunds: refunds.map((row) => ({
        id: row.id,
        paymentId: row.payment_id,
        amountMinor: Number(row.amount_minor),
        status: row.status as 'pending' | 'succeeded' | 'failed',
        reason: row.reason,
        createdMs: row.created_at.getTime(),
      })),
      disputes: disputes.map((row) => ({
        id: row.id,
        amountMinor: Number(row.amount_minor),
        status: row.status,
        reason: row.reason,
        evidenceDueMs: row.evidence_due_at?.getTime() ?? null,
      })),
      actions: actionsOf(money),
      isMock: main?.provider === 'mock',
    };
  }

  private userId(): string | null {
    const actor = this.context.currentActor();
    return actor.kind === 'member' ? actor.userId : null;
  }
}

export function actionsOf(money: ReservationMoney): PaymentActions {
  const { main, fee } = money;
  const nowMs = Date.now();
  const due = dueFee(toFacts(money, nowMs));
  const isOwed = main?.status === 'card_saved' && !!due && due.feeMinor > 0;
  const isFeeLive = fee !== null && LIVE_FEE.includes(fee.status);
  const canClaim = isOwed && nowMs <= claimEndMs(money);
  const paid = [main, fee].filter(
    (row): row is PaymentRecord =>
      row?.status === 'succeeded' && row.capturedMinor > row.refundedMinor,
  );
  const linked = [fee, main].find(
    (row) =>
      row !== null &&
      (row.linkExpiresMs ?? 0) > nowMs &&
      (row.purpose === 'cancellation_fee'
        ? row.status === 'requires_action'
        : row.parentId !== null &&
          (row.status === 'pending' || row.status === 'requires_action')),
  );
  return {
    charge:
      canClaim && !isFeeLive
        ? {
            suggestedMinor: due.feeMinor,
            maxMinor: due.feeMinor,
            minMinor: MIN_CHARGE_MINOR,
            untilMs: money.reservation.startMs + FEE_CLAIM_MS,
          }
        : null,
    waive:
      isOwed &&
      fee?.status !== 'succeeded' &&
      fee?.status !== 'processing' &&
      money.reservation.paymentStatus !== 'waived',
    refund:
      paid.length > 0
        ? { maxMinor: paid[0].capturedMinor - paid[0].refundedMinor }
        : null,
    link: linked
      ? { url: payUrl(linked.id), expiresMs: linked.linkExpiresMs! }
      : null,
  };
}

const hadMoney = (main: PaymentRecord) =>
  !['pending', 'requires_action', 'failed', 'cancelled'].includes(main.status);
const toRow = (row: PaymentRecord): PaymentRow => ({
  id: row.id,
  purpose: row.purpose,
  status: row.status,
  amountMinor: row.amountMinor,
  capturedMinor: row.capturedMinor,
  refundedMinor: row.refundedMinor,
  currency: row.currency,
  cardBrand: row.cardBrand,
  cardLast4: row.cardLast4,
  failureCode: row.failureCode,
  createdMs: row.createdMs,
});

function toListItem(money: ReservationMoney): PaymentList['items'][number] {
  const { main, fee, reservation } = money;
  const held = (row: PaymentRecord | null) =>
    row ? row.capturedMinor - row.refundedMinor : 0;
  const due =
    main?.status === 'card_saved' && dueFee(toFacts(money, Date.now()));
  return {
    reservationId: money.reservationId,
    code: money.code,
    guestName: money.guestName,
    startMs: reservation.startMs,
    partySize: reservation.partySize,
    reservationStatus: reservation.status,
    paymentStatus: reservation.paymentStatus,
    isDisputed: money.isDisputed,
    heldMinor: held(main) + held(fee),
    feeMinor:
      fee?.amountMinor ?? (due && due.feeMinor > 0 ? due.feeMinor : null),
    currency: main?.currency ?? 'JPY',
    updatedMs: money.updatedMs,
  };
}

/** «人が決めることが残っている»。請求できる期限を過ぎたものは、もう決めることが無い */
const todoSql = (now: Date) => Prisma.sql`(
  EXISTS (SELECT 1 FROM payments.disputes d JOIN payments.payments p ON p.id = d.payment_id
    WHERE p.ref_id = r.id AND d.status IN ('needs_response', 'warning_needs_response'))
  OR (r.start_at > ${now}::timestamptz - make_interval(secs => ${FEE_CLAIM_MS / 1000}::float8) AND (
    r.payment_status = 'fee_failed'
    OR (r.payment_status = 'fee_pending' AND NOT EXISTS (SELECT 1 FROM payments.payments p
      WHERE p.ref_id = r.id AND p.purpose = 'cancellation_fee' AND p.status IN ('pending', 'processing'))))))`;

function readCursor(
  cursor: string | undefined,
): { at: Date; id: string } | null {
  const [, ms, id] =
    /^(\d{1,15})_([0-9a-f-]{36})$/.exec(cursor ?? '') ?? ([] as string[]);
  return ms && id ? { at: new Date(Number(ms)), id } : null;
}
