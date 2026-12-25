import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  GuestPaymentStep,
  GuestSettlement,
  GuestTerms,
} from '@shared/contracts/guestBooking';
import {
  type CancellationTerms,
  type CancelPreview,
  previewCancel,
  termsToJson,
  type VisitTime,
} from '@shared/domain/cancellationFee';
import {
  baseKindOf,
  dueNowMinor,
  policyText,
  type PolicyText,
} from '@shared/domain/paymentPolicy';
import type { ReservationPolicy } from '@shared/contracts/payments';
import { env } from '../../../core/config/env';
import { BusinessTransaction, conflict, type Tx } from '../../../core/business';
import { payLinkToken } from '../../../core/business/secrets';
import { LedgerRepository, LedgerWriter } from '../../../core/ledger';
import { PaymentAccounts } from './payment-accounts';
import { payUrl } from './payment-notices';
import {
  type ChosenPolicy,
  PaymentPolicies,
  type PolicyTarget,
} from './payment-policies';
import {
  type MainPurpose,
  type PaymentRecord,
  PaymentsStore,
  type ReservationMoney,
  toFacts,
  visitOf,
} from './payments.store';
import { guestSettlement, MIN_CHARGE_MINOR } from './settlement';
import { Settlement } from './settlement.service';

const MINUTE = 60_000;
/** カードの画面に入ったら、席の押さえをここまで延ばす。本人確認に時間がかかる客がいる */
export const PAY_HOLD_MS = 15 * MINUTE;
/** 延ばし続けて席を塞がない */
export const PAY_HOLD_LIMIT_MS = 40 * MINUTE;

const PURPOSE = {
  card_guarantee: 'card_guarantee',
  deposit: 'reservation_deposit',
  prepay: 'reservation_prepay',
} as const satisfies Record<GuestPaymentStep['kind'], MainPurpose>;

/**
 * #2197 客の予約の流れが使う入口。
 *
 * 【設計】ここは «始める» と «見せる» だけ。カードが通ったあとの確定・取り消したあとの返金は、
 * 台帳の変化を見て Settlement が続ける。呼ぶ側が順番を間違えても、お金と予約が食い違わない。
 */
@Injectable()
export class BookingPayments {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly store: PaymentsStore,
    private readonly policies: PaymentPolicies,
    private readonly accounts: PaymentAccounts,
    private readonly ledger: LedgerRepository,
    private readonly writer: LedgerWriter,
    private readonly settlement: Settlement,
  ) {}

  /** 確定の前に見せる決まり。決まりの無い店では null */
  async termsFor(
    input: PolicyTarget & { startMs: number; locale?: string },
  ): Promise<GuestTerms | null> {
    const chosen = await this.policies.choose(input);
    if (!chosen || chosen.policy.kind === 'none') return null;
    const [account, store] = await Promise.all([
      this.accounts.forStore(input.storeId),
      this.readStore(input.storeId),
    ]);
    const { policy, terms } = chosen;
    const text = textOf(policy, terms, {
      storeName: store.name,
      locale: input.locale ?? 'ja',
      visit: { ...store.visit, ...input },
    });
    if (!terms || !account?.canCharge) {
      // カードを預かれない。取り消しの決まりだけを見せる
      return {
        policyId: policy.id,
        kind: 'none',
        dueNowMinor: 0,
        maxFeeMinor: 0,
        currency: terms?.currency ?? 'JPY',
        lines: [
          ...text.fees.map(({ when, fee }) => `${when}: ${fee}`),
          ...text.notes,
        ],
      };
    }
    return {
      policyId: policy.id,
      kind: terms.kind,
      dueNowMinor: dueNowMinor(terms),
      maxFeeMinor: terms.maxFeeMinor,
      currency: terms.currency,
      lines: [
        text.summary,
        ...text.fees.map(({ when, fee }) => `${when}: ${fee}`),
        ...text.notes,
      ],
    };
  }

  /**
   * 仮押さえの予約の支払いを始める。カードが要らなければ null（そのまま確定してよい）。
   * 同じ予約で何度呼んでも、条件が同じなら同じ手続きを返す。
   */
  async begin(input: {
    storeId: string;
    reservationId: string;
    /** 客に見せた決まりの版 */
    agreedPolicyId: string | null;
  }): Promise<GuestPaymentStep | null> {
    const account = await this.accounts.forStore(input.storeId);
    if (!account?.canCharge) return null;
    const { reservationId, storeId } = input;
    let seq: number | null = null;
    let replaced: PaymentRecord | null = null;
    const step = await this.transaction.run(async (tx) => {
      replaced = null;
      await this.ledger.lockStore(tx, storeId);
      const money = await this.store.load(reservationId, tx);
      if (!money || money.storeId !== storeId) return null;
      if (money.reservation.status !== 'hold') return stepOf(money);
      const chosen = await this.chooseFor(tx, money);
      const { terms, policy } = chosen ?? {};
      if (!terms || !policy) return null;
      if (policy.id !== input.agreedPolicyId) {
        throw conflict('TERMS_CHANGED', undefined, { policyId: policy.id });
      }
      const { main } = money;
      const nowMs = Date.now();
      const holdExpiresMs = Math.max(
        money.holdExpiresMs ?? 0,
        Math.min(nowMs + PAY_HOLD_MS, money.createdMs + PAY_HOLD_LIMIT_MS),
      );
      const isSame =
        main !== null &&
        ['pending', 'requires_action', 'processing'].includes(main.status) &&
        main.policyId === policy.id &&
        isSameTerms(money.terms, terms);
      const id = isSame ? main.id : randomUUID();
      if (isSame) {
        await tx.payments.update({
          where: { id },
          data: { link_expires_at: new Date(holdExpiresMs) },
          select: { id: true },
        });
      } else {
        // 人数や日時を選び直した。前の額の手続きは使わせない
        if (
          main &&
          !['cancelled', 'failed', 'released'].includes(main.status)
        ) {
          replaced = main;
        }
        await this.store.create(tx, {
          id,
          purpose: PURPOSE[terms.kind as GuestPaymentStep['kind']],
          reservationId,
          storeId,
          accountRowId: account.rowId,
          policyId: policy.id,
          provider: account.gateway.provider,
          isLive: account.gateway.isLive,
          amountMinor: dueNowMinor(terms),
          currency: terms.currency,
          terms: { ...termsToJson(terms), version: policy.version },
          linkExpiresMs: holdExpiresMs,
          sequence: money.payments.filter(
            (item) => item.purpose !== 'cancellation_fee',
          ).length,
        });
      }
      seq = await this.writer.notePayment(tx, storeId, reservationId, {
        paymentStatus: 'pending',
        holdExpiresMs,
      });
      return {
        kind: terms.kind as GuestPaymentStep['kind'],
        amountMinor: dueNowMinor(terms),
        currency: terms.currency,
        payToken: payLinkToken(id),
        url: payUrlOf(id),
        expiresMs: holdExpiresMs,
      };
    });
    if (seq !== null) this.writer.announce(storeId, seq);
    if (replaced) await this.settlement.abandon(replaced);
    return step;
  }

  /** 支払いの手続きが残っていれば、その入口。画面を開き直したときに使う */
  async currentStep(input: {
    storeId: string;
    reservationId: string;
  }): Promise<GuestPaymentStep | null> {
    const money = await this.store.load(input.reservationId);
    return money?.storeId === input.storeId ? stepOf(money) : null;
  }

  /** 取り消したあと・来店が無かったあとに、客へ示す金額 */
  async settlementOf(input: {
    storeId: string;
    reservationId: string;
  }): Promise<GuestSettlement | null> {
    const money = await this.store.load(input.reservationId);
    if (!money || money.storeId !== input.storeId) return null;
    return guestSettlement(toFacts(money, Date.now()));
  }

  /** いま客が取り消すといくらか。お金の動きが無い予約では null（0 円） */
  async cancelPreview(input: {
    storeId: string;
    reservationId: string;
  }): Promise<CancelPreview | null> {
    const money = await this.store.load(input.reservationId);
    if (!money || money.storeId !== input.storeId) return null;
    return previewOf(money, Date.now());
  }

  private async chooseFor(
    tx: Tx,
    money: ReservationMoney,
  ): Promise<ChosenPolicy | null> {
    const lines = await tx.reservation_courses.findMany({
      where: { reservation_id: money.reservationId },
      select: {
        course_id: true,
        quantity: true,
        unit_amount: true,
        currency: true,
      },
    });
    return this.policies.choose(
      {
        storeId: money.storeId,
        serviceDate: money.serviceDate,
        partySize: money.reservation.partySize,
        courses: lines.map((line) => ({
          courseId: line.course_id,
          quantity: line.quantity,
          unitAmount:
            line.unit_amount === null ? null : Number(line.unit_amount),
          currency: line.currency,
        })),
      },
      tx,
    );
  }

  private async readStore(storeId: string) {
    const row = await this.transaction.db.stores.findUniqueOrThrow({
      where: { id: storeId },
      select: {
        display_name: true,
        timezone: true,
        restaurants: { select: { name: true } },
        store_settings: { select: { day_end_hour: true } },
      },
    });
    return {
      name: row.restaurants?.name ?? row.display_name ?? '',
      visit: {
        timeZone: row.timezone,
        dayEndHour: row.store_settings?.day_end_hour ?? 29,
      },
    };
  }
}

/** 決まりの文。予約の画面・カードの画面・同意の控えが同じ文になる */
export function textOf(
  policy: Pick<ReservationPolicy, 'conditions'> &
    Parameters<typeof policyText>[0]['policy'],
  terms: CancellationTerms | null,
  options: { storeName: string; locale: string; visit: VisitTime },
): PolicyText {
  return policyText(
    {
      policy,
      storeName: options.storeName,
      currency: terms?.currency ?? 'JPY',
      locale: options.locale,
      booking: terms ? { terms, visit: options.visit } : undefined,
    },
    baseKindOf(policy, policy.conditions.target),
  );
}

export function previewOf(
  money: ReservationMoney,
  atMs: number,
): CancelPreview | null {
  const { main, terms, reservation } = money;
  const holdsMoney =
    main !== null &&
    ['card_saved', 'authorized', 'succeeded'].includes(main.status);
  // 店が受ける前に取りやめるなら、いつでも 0 円
  if (!holdsMoney || !terms || reservation.confirmedMs === null) return null;
  const isAuthorized = main.status === 'authorized';
  return previewCancel(
    {
      terms,
      visit: visitOf(money),
      atMs,
      partySize: reservation.partySize,
      minChargeMinor: MIN_CHARGE_MINOR,
    },
    {
      capturedMinor: isAuthorized ? main.amountMinor : main.capturedMinor,
      refundedMinor: main.refundedMinor,
    },
  );
}

function stepOf(money: ReservationMoney): GuestPaymentStep | null {
  const { main, reservation } = money;
  const isOpen =
    main !== null &&
    ['pending', 'requires_action'].includes(main.status) &&
    ['hold', 'requested', 'confirmed'].includes(reservation.status) &&
    (main.linkExpiresMs ?? 0) > Date.now();
  if (!isOpen) return null;
  const kind = (Object.keys(PURPOSE) as GuestPaymentStep['kind'][]).find(
    (item) => PURPOSE[item] === main.purpose,
  )!;
  return {
    kind,
    amountMinor: main.amountMinor,
    currency: main.currency,
    payToken: payLinkToken(main.id),
    url: payUrlOf(main.id),
    expiresMs: main.linkExpiresMs!,
  };
}

/** アプリから開くための URL。画面の置き場が決まっていない環境では付けない */
const payUrlOf = (paymentId: string) =>
  env.BUSINESS_WEB_BASE_URL ? payUrl(paymentId) : undefined;

const isSameTerms = (a: CancellationTerms | null, b: CancellationTerms) =>
  a !== null &&
  JSON.stringify(termsToJson(a)) === JSON.stringify(termsToJson(b));
