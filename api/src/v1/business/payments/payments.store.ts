import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  type CancellationTerms,
  termsFromJson,
} from '@shared/domain/cancellationFee';
import type {
  CancelledBy,
  ReservationPaymentStatus,
} from '@shared/domain/ledger/types';
import type { ReservationStatus } from '@shared/domain/reservationStatus';
import { Prisma } from '../../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../../core/business';
import { payLinkToken, hashSecret } from '../../../core/business/secrets';
import type { GatewayIntent, GatewayProvider } from './gateway/payment-gateway';
import {
  type PaymentRowStatus,
  refundDue,
  type RefundDue,
  type ReservationFacts,
  type SettlementFacts,
} from './settlement';

export const MAIN_PURPOSES = [
  'card_guarantee',
  'reservation_deposit',
  'reservation_prepay',
] as const;
export type MainPurpose = (typeof MAIN_PURPOSES)[number];
export type ReservationPurpose = MainPurpose | 'cancellation_fee';
export const WAIVED = 'waived';
export const SUPERSEDED = 'superseded';
/** 練習用の店の口座。実在しない */
export const PRACTICE_ACCOUNT = 'acct_mock_practice';

/** `payments.payments` の 1 行。金額は数値に直してある */
export type PaymentRecord = {
  id: string;
  storeId: string;
  reservationId: string;
  purpose: ReservationPurpose;
  accountRowId: string | null;
  /** 決済会社の側の口座の番号 */
  accountId: string;
  parentId: string | null;
  policyId: string | null;
  provider: GatewayProvider;
  intentId: string | null;
  customerId: string | null;
  paymentMethodId: string | null;
  cardBrand: string | null;
  cardLast4: string | null;
  status: PaymentRowStatus;
  amountMinor: number;
  capturedMinor: number;
  refundedMinor: number;
  currency: string;
  captureBeforeMs: number | null;
  terms: Prisma.JsonObject;
  agreedMs: number | null;
  failureCode: string | null;
  linkExpiresMs: number | null;
  createdMs: number;
  updatedMs: number;
  lockNo: number;
  /** キャンセル料の行だけ: 次に試す時刻と、何回試したか、返事を待っている途中か */
  nextAttemptMs: number | null;
  attempts: number;
  isSending: boolean;
  autoChargeAfterHours: number | null;
};

export type ReservationMoney = {
  storeId: string;
  organizationId: string;
  storeName: string;
  isDemo: boolean;
  timeZone: string;
  dayEndHour: number;
  needsApproval: boolean;
  reservationId: string;
  code: string;
  guestName: string | null;
  guestId: string | null;
  guestLanguage: string;
  serviceDate: string;
  holdExpiresMs: number | null;
  requestExpiresMs: number | null;
  createdMs: number;
  updatedMs: number;
  isDisputed: boolean;
  reservation: ReservationFacts;
  /** 古い順 */
  payments: readonly PaymentRecord[];
  /** いま効いている «席の押さえ» の支払いと、キャンセル料 */
  main: PaymentRecord | null;
  fee: PaymentRecord | null;
  terms: CancellationTerms | null;
};

/** 姿を写したことで変わったこと。連絡が要るかどうかを決める */
export type AppliedIntent = {
  /** この更新で «支払い済み» になった */
  isPaid: boolean;
  /** この更新で «断られた» に変わった返金の行 */
  refusedRefundIds: readonly string[];
};

/** 決済会社が受け付けたかどうかが、まだ分からない返金 */
export type WaitingRefund = {
  id: string;
  amountMinor: number;
  /** 決まりどおりの返金なら、頼んだときの `RefundDue.key`。店の人が選んだ返金は null */
  dueKey: string | null;
};
type RefundRow = {
  payment_id: string;
  status: string;
  idempotency_key: string;
  created_at: Date;
  updated_at: Date;
};

type Row = {
  store_id: string;
  organization_id: string;
  store_name: string | null;
  is_demo: boolean;
  timezone: string;
  day_end_hour: number;
  web_confirm_mode: string;
  id: string;
  code: string;
  status: ReservationStatus;
  payment_status: ReservationPaymentStatus;
  is_disputed: boolean;
  party_size: number;
  start_at: Date;
  service_date: string;
  guest_name: string | null;
  guest_id: string | null;
  guest_language: string;
  hold_expires_at: Date | null;
  request_expires_at: Date | null;
  confirmed_at: Date | null;
  left_at: Date | null;
  cancelled_at: Date | null;
  cancelled_by: CancelledBy | null;
  cancel_reason: string | null;
  created_at: Date;
  updated_at: Date;
};

const ms = (at: Date | null) => at?.getTime() ?? null;

/** #2197 予約のお金の読み書き。決済会社は呼ばない */
@Injectable()
export class PaymentsStore {
  constructor(private readonly transaction: BusinessTransaction) {}

  async load(
    reservationId: string,
    tx: Tx = this.transaction.db,
  ): Promise<ReservationMoney | null> {
    const [found] = await this.loadMany([reservationId], tx);
    return found ?? null;
  }

  async loadMany(
    reservationIds: readonly string[],
    tx: Tx = this.transaction.db,
  ): Promise<ReservationMoney[]> {
    if (reservationIds.length === 0) return [];
    const rows = await tx.$queryRaw<Row[]>`
      SELECT s.id AS store_id, s.organization_id, COALESCE(m.name, s.display_name) AS store_name, s.is_demo, s.timezone, t.day_end_hour, t.web_confirm_mode,
        r.id, r.code, r.status, r.payment_status, r.is_disputed, r.party_size, r.start_at,
        to_char(r.service_date, 'YYYY-MM-DD') AS service_date, r.guest_name, r.guest_id, r.guest_language,
        r.hold_expires_at, r.request_expires_at, r.confirmed_at, r.left_at,
        r.cancelled_at, r.cancelled_by, r.cancel_reason, r.created_at, r.updated_at
      FROM booking.reservations r
      JOIN business.stores s ON s.id = r.store_id
      JOIN booking.store_settings t ON t.store_id = s.id
      LEFT JOIN restaurants m ON m.id = s.restaurant_id
      WHERE r.id = ANY(${[...reservationIds]}::uuid[])`;
    const payments = await this.records(tx, {
      ref_id: { in: [...reservationIds] },
      purpose: { in: [...MAIN_PURPOSES, 'cancellation_fee'] },
    });
    return rows.map((row) => {
      const own = payments.filter((item) => item.reservationId === row.id);
      const main = own.findLast((item) => item.purpose !== 'cancellation_fee');
      const fee = own.findLast(
        (item) =>
          item.purpose === 'cancellation_fee' &&
          (!main || item.createdMs >= main.createdMs),
      );
      return {
        storeId: row.store_id,
        organizationId: row.organization_id,
        storeName: row.store_name ?? '',
        isDemo: row.is_demo,
        timeZone: row.timezone,
        dayEndHour: row.day_end_hour,
        needsApproval: row.web_confirm_mode === 'request',
        reservationId: row.id,
        code: row.code,
        guestName: row.guest_name,
        guestId: row.guest_id,
        guestLanguage: row.guest_language,
        serviceDate: row.service_date,
        holdExpiresMs: ms(row.hold_expires_at),
        requestExpiresMs: ms(row.request_expires_at),
        createdMs: row.created_at.getTime(),
        updatedMs: row.updated_at.getTime(),
        isDisputed: row.is_disputed,
        reservation: {
          status: row.status,
          paymentStatus: row.payment_status,
          startMs: row.start_at.getTime(),
          partySize: row.party_size,
          confirmedMs: ms(row.confirmed_at),
          leftMs: ms(row.left_at),
          cancelledMs: ms(row.cancelled_at),
          cancelledBy: row.cancelled_by,
          cancelReason: row.cancel_reason,
        },
        payments: own,
        main: main ?? null,
        fee: fee ?? null,
        terms: main ? termsFromJson(main.terms) : null,
      };
    });
  }

  async find(
    where: Prisma.paymentsWhereInput,
    tx: Tx = this.transaction.db,
  ): Promise<PaymentRecord | null> {
    const [found] = await this.records(tx, where);
    return found ?? null;
  }

  private async records(
    tx: Tx,
    where: Prisma.paymentsWhereInput,
  ): Promise<PaymentRecord[]> {
    const rows = await tx.payments.findMany({
      where,
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      include: {
        accounts: { select: { provider_account_id: true } },
        reservation_policies: { select: { auto_charge_after_hours: true } },
        operations: {
          where: { kind: 'charge_fee' },
          select: { status: true, attempts: true, next_attempt_at: true },
        },
      },
    });
    return rows.map((row) => {
      const [charge] = row.operations;
      return {
        id: row.id,
        storeId: row.store_id,
        reservationId: row.ref_id,
        purpose: row.purpose as ReservationPurpose,
        accountRowId: row.account_id,
        accountId: row.accounts?.provider_account_id ?? PRACTICE_ACCOUNT,
        parentId: row.parent_payment_id,
        policyId: row.policy_id,
        provider: row.provider as GatewayProvider,
        intentId: row.provider_setup_id ?? row.provider_payment_id,
        customerId: row.provider_customer_id,
        paymentMethodId: row.provider_payment_method_id,
        cardBrand: row.card_brand,
        cardLast4: row.card_last4,
        status: row.status as PaymentRowStatus,
        amountMinor: Number(row.amount_minor),
        capturedMinor: Number(row.captured_minor),
        refundedMinor: Number(row.refunded_minor),
        currency: row.currency,
        captureBeforeMs: ms(row.capture_before),
        terms: row.terms_snapshot as Prisma.JsonObject,
        agreedMs: ms(row.agreed_at),
        failureCode: row.failure_code,
        linkExpiresMs: ms(row.link_expires_at),
        createdMs: row.created_at.getTime(),
        updatedMs: row.updated_at.getTime(),
        lockNo: row.lock_no,
        nextAttemptMs:
          charge && (charge.status === 'queued' || charge.status === 'sent')
            ? charge.next_attempt_at.getTime()
            : null,
        attempts: charge?.attempts ?? 0,
        isSending: charge?.status === 'sent',
        autoChargeAfterHours:
          row.reservation_policies?.auto_charge_after_hours ?? null,
      };
    });
  }

  /** 新しい支払いの行。URL の鍵は行の ID から作るので、ハッシュも一緒に入れておく */
  async create(
    tx: Tx,
    row: {
      id: string;
      purpose: ReservationPurpose;
      reservationId: string;
      storeId: string;
      accountRowId: string | null;
      parentId?: string | null;
      policyId: string | null;
      provider: GatewayProvider;
      isLive: boolean;
      status?: PaymentRowStatus;
      amountMinor: number;
      currency: string;
      terms: Prisma.InputJsonObject;
      failureCode?: string | null;
      linkExpiresMs: number;
      /** 同じ予約の何本目か。同時に 2 つ作ろうとしても 1 つしか入らない */
      sequence: number;
    },
  ): Promise<void> {
    const group = row.purpose === 'cancellation_fee' ? 'fee' : 'main';
    await tx.payments.create({
      data: {
        id: row.id,
        store_id: row.storeId,
        purpose: row.purpose,
        ref_id: row.reservationId,
        account_id: row.accountRowId,
        parent_payment_id: row.parentId ?? null,
        policy_id: row.policyId,
        provider: row.provider,
        is_live: row.isLive,
        status: row.status ?? 'pending',
        amount_minor: row.amountMinor,
        currency: row.currency,
        terms_snapshot: row.terms,
        failure_code: row.failureCode ?? null,
        link_token_hash: hashSecret(payLinkToken(row.id)),
        link_expires_at: new Date(row.linkExpiresMs),
        idempotency_key: `${group}:${row.reservationId}:${row.sequence}`,
        created_at: new Date(Date.now()),
      },
      select: { id: true },
    });
  }

  /**
   * 1 行を直す。読んだときから誰かが直していたら false（読み直してからやり直してもらう）。
   */
  async update(
    tx: Tx,
    record: Pick<PaymentRecord, 'id' | 'lockNo'>,
    set: Prisma.paymentsUpdateManyMutationInput,
  ): Promise<boolean> {
    const { count } = await tx.payments.updateMany({
      where: { id: record.id, lock_no: record.lockNo },
      data: {
        ...set,
        lock_no: { increment: 1 },
        updated_at: new Date(Date.now()),
      },
    });
    return count === 1;
  }

  /**
   * 決済会社の «いまの姿» を行に写す。返金も一緒に写す（店が決済会社の画面で直接返したものも入る）。
   * 誰かが先に直していたら null。呼ぶのは Settlement だけ（結果で要る連絡を、同じトランザクションで積むため）
   */
  async applyIntent(
    tx: Tx,
    record: PaymentRecord,
    intent: GatewayIntent,
    extra: Prisma.paymentsUpdateManyMutationInput = {},
  ): Promise<AppliedIntent | null> {
    if (intent.paymentId !== null && intent.paymentId !== record.id) {
      throw new Error('PAYMENT_INTENT_MISMATCH');
    }
    const isWritten = await this.update(tx, record, {
      ...(intent.kind === 'setup'
        ? { provider_setup_id: intent.id }
        : { provider_payment_id: intent.id }),
      provider_customer_id: intent.customerId ?? record.customerId,
      provider_payment_method_id:
        intent.paymentMethodId ?? record.paymentMethodId,
      card_brand: intent.card?.brand ?? record.cardBrand,
      card_last4: intent.card?.last4 ?? record.cardLast4,
      status: nextStatus(record, intent),
      captured_minor: intent.capturedMinor,
      refunded_minor: intent.refundedMinor,
      ...(intent.feeMinor === null
        ? {}
        : { provider_fee_minor: intent.feeMinor }),
      capture_before:
        intent.captureBeforeMs === null
          ? null
          : new Date(intent.captureBeforeMs),
      failure_code: record.failureCode === WAIVED ? WAIVED : intent.failureCode,
      ...extra,
    });
    if (!isWritten) return null;
    const refusedRefundIds: string[] = [];
    for (const refund of intent.refunds) {
      const known = await tx.refunds.findFirst({
        where: {
          payment_id: record.id,
          OR: [
            { provider_refund_id: refund.id },
            ...(refund.refundId ? [{ id: refund.refundId }] : []),
          ],
        },
        select: { id: true, status: true, provider_refund_id: true },
      });
      if (known) {
        // 変わっていない行の時刻は動かさない。断られてからの時間を、次に頼む時の判断に使う
        const isSame =
          known.status === refund.status &&
          known.provider_refund_id === refund.id;
        if (!isSame) {
          // 受け付けた返事が届かず、番号を書き留めていない返金も、ここで初めて断られたと分かる
          if (known.status === 'pending' && refund.status === 'failed') {
            refusedRefundIds.push(known.id);
          }
          await tx.refunds.update({
            where: { id: known.id },
            data: {
              provider_refund_id: refund.id,
              status: refund.status,
              updated_at: new Date(Date.now()),
            },
            select: { id: true },
          });
        }
        continue;
      }
      await tx.refunds.create({
        data: {
          payment_id: record.id,
          provider_refund_id: refund.id,
          amount_minor: refund.amountMinor,
          status: refund.status,
          reason: 'external',
          idempotency_key: `external:${refund.id}`,
        },
        select: { id: true },
      });
    }
    return {
      isPaid: record.status !== 'succeeded' && intent.state === 'succeeded',
      refusedRefundIds,
    };
  }

  // ---- 返金。1 件 = refunds の 1 行 = operations の 1 行 = 決済会社に渡す鍵 1 つ ----

  /** 返金の行と、送る控えを一緒に残す。送る前に止まっても、見回りが続きから送る */
  async createRefund(
    tx: Tx,
    row: {
      id: string;
      paymentId: string;
      key: string;
      amountMinor: number;
      reason: string;
      requestedBy: string | null;
    },
  ): Promise<void> {
    const { id, paymentId, amountMinor, requestedBy } = row;
    await tx.refunds.create({
      data: {
        id,
        payment_id: paymentId,
        idempotency_key: row.key,
        amount_minor: amountMinor,
        status: 'pending',
        reason: row.reason,
        requested_by: requestedBy,
        created_at: new Date(Date.now()),
      },
      select: { id: true },
    });
    const key = refundKey(paymentId, id);
    const options = { amountMinor, requestedBy };
    await this.noteOperation(paymentId, 'refund', key, options, tx);
  }

  /**
   * 決まりどおりの返金を 1 件開く。断られた返金は «失敗» のまま残し、間をおいて新しい 1 件にする
   * （断られた鍵でもう一度頼むと、決済会社は同じ «断り» を返し続ける）。間をおいている間は null。
   * 店の行を握り、結果の分からない返金が無いことを確かめてから呼ぶ
   */
  async openDueRefund(
    tx: Tx,
    paymentId: string,
    due: RefundDue,
    wait: { retryAfterMs: number; decidedMs: number | null },
  ): Promise<WaitingRefund | null> {
    const rows = await tx.refunds.findMany({
      where: {
        payment_id: paymentId,
        OR: [
          { idempotency_key: due.key },
          { idempotency_key: { startsWith: `${due.key}:` } },
        ],
      },
      orderBy: { created_at: 'desc' },
      select: { status: true, updated_at: true },
    });
    const last = rows.at(0);
    if (last?.status === 'failed') {
      const failedMs = last.updated_at.getTime();
      // 断られた後に取り消し直したのなら、前の断りを待たない
      const isSameDecision = failedMs >= (wait.decidedMs ?? 0);
      if (isSameDecision && Date.now() < failedMs + wait.retryAfterMs) {
        return null;
      }
    }
    const id = randomUUID();
    await this.createRefund(tx, {
      id,
      paymentId,
      key: rows.length > 0 ? `${due.key}:${rows.length}` : due.key,
      amountMinor: due.amountMinor,
      reason: due.by === 'guest' ? 'guest_cancelled' : 'store_cancelled',
      requestedBy: null,
    });
    return { id, amountMinor: due.amountMinor, dueKey: due.key };
  }

  /** 結果が分からない返金。古い順。控えが «済み» なら、番号を写せていなくても受け付けられている */
  async waitingRefunds(
    paymentId: string,
    tx: Tx = this.transaction.db,
  ): Promise<WaitingRefund[]> {
    const rows = await tx.$queryRaw<
      { id: string; amount_minor: bigint; idempotency_key: string }[]
    >`
      SELECT r.id, r.amount_minor, r.idempotency_key FROM payments.refunds r
      LEFT JOIN payments.operations o ON o.idempotency_key = ${refundKey(paymentId, '')} || r.id::text
      WHERE r.payment_id = ${paymentId}::uuid AND r.status = 'pending' AND r.provider_refund_id IS NULL
        AND o.status IS DISTINCT FROM 'done'
      ORDER BY r.created_at, r.id`;
    return rows.map((row) => ({
      id: row.id,
      amountMinor: Number(row.amount_minor),
      dueKey: dueKeyIn(row.idempotency_key),
    }));
  }

  /** 結果が分からない返金を扱う番を取る。ほかの処理が返事を待っている間は false。店の行を握ってから呼ぶ */
  async claimRefund(
    tx: Tx,
    paymentId: string,
    { id, amountMinor }: WaitingRefund,
  ): Promise<boolean> {
    const key = refundKey(paymentId, id);
    const row = await tx.operations.findUnique({
      where: { idempotency_key: key },
      select: { status: true, next_attempt_at: true },
    });
    if (row?.status === 'sent' && row.next_attempt_at.getTime() > Date.now()) {
      return false;
    }
    await this.noteOperation(paymentId, 'refund', key, { amountMinor }, tx);
    return true;
  }

  /** 断られた・やめた。その間に別の処理が «受け付けられた» と書いていたら false */
  async refuseRefund(tx: Tx, id: string): Promise<boolean> {
    const { count } = await tx.refunds.updateMany({
      where: { id, status: 'pending', provider_refund_id: null },
      data: { status: 'failed', updated_at: new Date(Date.now()) },
    });
    return count === 1;
  }

  /** 断られたまま、代わりの返金がまだ通っていないものがあるか */
  async hasFailedRefund(
    money: ReservationMoney,
    tx: Tx = this.transaction.db,
  ): Promise<boolean> {
    const rows = await tx.refunds.findMany({
      where: { payment_id: { in: money.payments.map(({ id }) => id) } },
    });
    return rows.some(
      (row) =>
        // 代わりの返金を頼んだが、まだ受け付けられていない
        (row.status === 'pending' && !row.provider_refund_id) ||
        isUnreturned(row, rows, money),
    );
  }

  /** 受け付けられたが、客に戻ったかどうかがまだ決まっていない返金のある支払い */
  async withPendingRefunds(paymentIds: readonly string[]): Promise<string[]> {
    const rows = await this.transaction.db.refunds.findMany({
      where: { payment_id: { in: [...paymentIds] }, status: 'pending' },
      select: { payment_id: true },
      distinct: ['payment_id'],
    });
    return rows.map((row) => row.payment_id);
  }

  /** 店がまだ答えていない申し立てがあるか */
  async hasDisputeToAnswer(reservationId: string, tx: Tx): Promise<boolean> {
    const count = await tx.disputes.count({
      where: {
        status: { in: ['needs_response', 'warning_needs_response'] },
        payments: { ref_id: reservationId },
      },
    });
    return count > 0;
  }

  // ---- 決済会社へ頼むことの控え ----

  /**
   * お金が動く頼みのうち、実行されたかどうかが分からないもの。古い順。
   * 受け付けられた返金は、`silentMs` の間 «いまの姿» を取り直せていなければ、結果が分からないとみなす
   */
  async unknownOperations(
    reservationId: string,
    silentMs: number,
    tx: Tx,
  ): Promise<{ id: string; createdMs: number; attempts: number | null }[]> {
    const accepted = await tx.refunds.findMany({
      where: {
        status: 'pending',
        provider_refund_id: { not: null },
        payments: {
          ref_id: reservationId,
          updated_at: { lte: new Date(Date.now() - silentMs) },
        },
      },
      orderBy: { created_at: 'asc' },
      select: { id: true, payments: { select: { updated_at: true } } },
    });
    const rows = await tx.operations.findMany({
      where: {
        status: 'sent',
        kind: { in: ['charge_fee', 'refund', 'capture'] },
        payments: {
          ref_id: reservationId,
          purpose: { in: [...MAIN_PURPOSES, 'cancellation_fee'] },
        },
      },
      orderBy: { created_at: 'asc' },
    });
    return [
      ...rows.map((row) => ({
        id: row.id,
        createdMs: row.created_at.getTime(),
        // 何回目の請求か。返金と確定は、試し直すたびに新しい控えになる
        attempts: row.kind === 'charge_fee' ? row.attempts : null,
      })),
      ...accepted.map((row) => ({
        id: row.id,
        createdMs: row.payments.updated_at.getTime(),
        attempts: null,
      })),
    ];
  }

  /** 呼ぶ前に残し、何回目かを返す。途中で落ちても、見回りが拾ってやり直せる */
  async noteOperation(
    paymentId: string,
    kind: 'create_intent' | 'capture' | 'cancel' | 'refund' | 'detach_card',
    key: string,
    options: { amountMinor?: number; requestedBy?: string | null } = {},
    tx: Tx = this.transaction.db,
  ): Promise<number> {
    const now = Date.now();
    const { attempts } = await tx.operations.upsert({
      where: { idempotency_key: key },
      create: {
        payment_id: paymentId,
        kind,
        idempotency_key: key,
        amount_minor: options.amountMinor ?? null,
        requested_by: options.requestedBy ?? null,
        status: 'sent',
        attempts: 1,
        next_attempt_at: new Date(now + RETRY_AFTER_MS),
        created_at: new Date(now),
      },
      update: {
        status: 'sent',
        attempts: { increment: 1 },
        next_attempt_at: new Date(now + RETRY_AFTER_MS),
        updated_at: new Date(now),
      },
      select: { attempts: true },
    });
    return attempts;
  }

  /** これから送る請求。送る前に止まっても、見回りが拾う */
  async queueCharge(
    tx: Tx,
    paymentId: string,
    key: string,
    amountMinor: number,
  ): Promise<void> {
    await tx.operations.create({
      data: {
        payment_id: paymentId,
        kind: 'charge_fee',
        idempotency_key: key,
        amount_minor: amountMinor,
        next_attempt_at: new Date(Date.now()),
        created_at: new Date(Date.now()),
      },
      select: { id: true },
    });
  }

  /**
   * 請求を送る番を取り、何回目かを返す。ほかの処理が送っている途中・まだ時刻ではない・もうやめたなら null。
   * 店の行を握ってから呼ぶ。返事を受け取れなかった請求は、同じ回数（＝同じ鍵）で送り直す
   */
  async claimCharge(tx: Tx, key: string): Promise<number | null> {
    const now = Date.now();
    const row = await tx.operations.findUnique({
      where: { idempotency_key: key },
      select: { status: true, attempts: true, next_attempt_at: true },
    });
    const isWaiting = row?.status === 'queued' || row?.status === 'sent';
    if (!isWaiting || row.next_attempt_at.getTime() > now) return null;
    const attempts = row.status === 'sent' ? row.attempts : row.attempts + 1;
    await tx.operations.update({
      where: { idempotency_key: key },
      data: {
        status: 'sent',
        attempts,
        next_attempt_at: new Date(now + RETRY_AFTER_MS),
        updated_at: new Date(now),
      },
      select: { id: true },
    });
    return attempts;
  }

  /**
   * 請求をやめる間、試し直しの番を渡さない。渡すと、取り消している途中の支払いを試し直す。
   * やめられずに止まったら、少し後か、元の予定の遅いほうから続く。店の行を握ってから呼ぶ
   */
  async postponeCharge(tx: Tx, key: string): Promise<void> {
    const until = new Date(Date.now() + RETRY_AFTER_MS);
    await tx.operations.updateMany({
      where: {
        idempotency_key: key,
        status: 'queued',
        next_attempt_at: { lt: until },
      },
      data: { next_attempt_at: until },
    });
  }

  /** 断られて終わった回数と、最後に断られた時刻 */
  async lastFailure(
    key: string,
  ): Promise<{ count: number; atMs: number } | null> {
    const rows = await this.transaction.db.operations.findMany({
      where: {
        status: 'failed',
        OR: [
          { idempotency_key: key },
          { idempotency_key: { startsWith: `${key}:` } },
        ],
      },
      select: { updated_at: true },
      orderBy: { updated_at: 'desc' },
    });
    return rows.length > 0
      ? { count: rows.length, atMs: rows[0].updated_at.getTime() }
      : null;
  }

  async finishOperation(
    key: string,
    result:
      | { status: 'done' }
      | { status: 'failed'; code: string }
      | { status: 'queued'; code: string; nextAttemptMs: number },
    tx: Tx = this.transaction.db,
  ): Promise<void> {
    await tx.operations.updateMany({
      where: { idempotency_key: key },
      data: {
        status: result.status,
        last_error: 'code' in result ? result.code : null,
        updated_at: new Date(Date.now()),
        ...('nextAttemptMs' in result
          ? { next_attempt_at: new Date(result.nextAttemptMs) }
          : {}),
      },
    });
  }
}

/** 返事が来ないまま落ちたとき、この時間のあとにやり直す */
export const RETRY_AFTER_MS = 5 * 60_000;
/** ほかの処理が先に書いていたとき、読み直してやり直す回数 */
export const MAX_TRIES = 5;

/** 決済会社に渡す鍵と、控えの鍵 */
export const refundKey = (paymentId: string, refundId: string) =>
  `pay_${paymentId}:refund:${refundId}`;
/** 店の人が選んだ返金の行の鍵 */
export const manualRefundKey = (refundId: string) => `manual:${refundId}`;
/** 決まりどおりの返金の行の鍵から、頼み直しの番号を除く。ほかの返金では null */
const dueKeyIn = (key: string) => /^\d+-\d+/.exec(key)?.[0] ?? null;
/** 受け取ったうち、まだ返していない額 */
export const heldMinor = (row: PaymentRecord): number =>
  row.capturedMinor - row.refundedMinor;
/** 新しい支払いに替わったのに、受け取った額が残っている支払い。全額を返すまで、店に返金してもらう（#2399） */
export const unreturnedPayments = ({
  payments,
  main,
  fee,
}: ReservationMoney): PaymentRecord[] =>
  payments.filter(
    (row) =>
      row.id !== main?.id &&
      row.id !== fee?.id &&
      row.status === 'succeeded' &&
      heldMinor(row) > 0,
  );
/** この支払いで、いま返すことになっている返金か。店の人が選んだ返金は、いつでもそうなる */
export const isDueRefund = (
  paymentId: string,
  dueKey: string | null,
  money: ReservationMoney,
): boolean =>
  dueKey === null ||
  (money.main?.id === paymentId
    ? refundDue(toFacts(money, Date.now()))?.key === dueKey
    : unreturnedPayments(money).some(({ id }) => id === paymentId));
/**
 * 断られた・やめた決まりどおりの返金のうち、もう返すことになっていないもの・新しい 1 件で頼み直したもの。
 * 店に «返金できませんでした。再度返金してください» と見せない
 */
export const isPastRefund = (
  row: RefundRow,
  rows: readonly RefundRow[],
  money: ReservationMoney,
): boolean => {
  const dueKey = dueKeyIn(row.idempotency_key);
  if (row.status !== 'failed' || dueKey === null) return false;
  return (
    !isDueRefund(row.payment_id, dueKey, money) ||
    rows.some(
      (next) =>
        next.payment_id === row.payment_id &&
        dueKeyIn(next.idempotency_key) === dueKey &&
        next.created_at > row.created_at,
    )
  );
};

/**
 * 断られたまま、客に戻っていない返金。断られた後に別の返金をしたか、全額を返し終えたら、もう違う。
 * 断られる前に頼んだ別の返金では、断られた分は戻らない（#2399）
 */
export const isUnreturned = (
  row: RefundRow,
  rows: readonly RefundRow[],
  money: ReservationMoney,
): boolean => {
  const payment = money.payments.find(({ id }) => id === row.payment_id);
  return (
    row.status === 'failed' &&
    !!payment &&
    heldMinor(payment) > 0 &&
    !isPastRefund(row, rows, money) &&
    !rows.some(
      (next) =>
        next.payment_id === row.payment_id &&
        next.status !== 'failed' &&
        next.created_at >= row.updated_at,
    )
  );
};

export const toFacts = (
  money: ReservationMoney,
  nowMs: number,
): SettlementFacts => ({
  nowMs,
  reservation: money.reservation,
  visit: visitOf(money),
  needsApproval: money.needsApproval,
  terms: money.terms,
  main: money.main,
  fee: money.fee && {
    ...money.fee,
    isWaived: money.fee.failureCode === WAIVED,
    isSuperseded: money.fee.failureCode === SUPERSEDED,
  },
  autoChargeAfterHours: money.main?.autoChargeAfterHours ?? null,
});
export const visitOf = (money: ReservationMoney) => ({
  startMs: money.reservation.startMs,
  serviceDate: money.serviceDate,
  timeZone: money.timeZone,
  dayEndHour: money.dayEndHour,
});

/** «いまの姿» から、行の状態。自分の側で終わりにした行は、古い通知で生き返らせない */
export function nextStatus(
  record: Pick<PaymentRecord, 'status' | 'purpose'>,
  intent: Pick<GatewayIntent, 'state'>,
): PaymentRowStatus {
  const isFee = record.purpose === 'cancellation_fee';
  switch (intent.state) {
    case 'card_saved':
      return record.status === 'released' ? 'released' : 'card_saved';
    case 'authorized':
    case 'succeeded':
      return intent.state;
    case 'processing':
      return 'processing';
    case 'cancelled':
      if (record.status === 'authorized' || record.status === 'released') {
        return 'released';
      }
      return record.status === 'failed' ? 'failed' : 'cancelled';
    case 'requires_card':
    case 'requires_action':
      // キャンセル料で «試し直す / 客に頼む / もうやめた» を決めるのはこちら。断られた支払いの姿では決まらない
      if (isFee && record.status !== 'processing') return record.status;
      return intent.state === 'requires_action' ? 'requires_action' : 'pending';
  }
}
