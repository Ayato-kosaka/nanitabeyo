import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  GuestPayPage,
  PayProblem,
  PayPurpose,
  PaySession,
  PayState,
  testCardInput,
} from '@shared/contracts/payments';
import { type PolicyText, policyTextLines } from '@shared/domain/paymentPolicy';
import type { z } from 'zod';
import type { Prisma } from '../../../../../shared/prisma/client';
import {
  BusinessTransaction,
  conflict,
  notFound,
} from '../../../core/business';
import { whereOfGuestLink } from '../../../core/business/guest-links';
import { AppLoggerService } from '../../../core/logger/logger.service';
import { GuestStores } from '../../guest-booking/guest-stores';
import { textOf } from './booking-payments';
import { askGateway } from './gateway/ask-gateway';
import { classifyFailure, type GatewayIntent } from './gateway/payment-gateway';
import { PaymentGateways } from './gateway/payment-gateways';
import { toPolicy } from './payment-policies';
import {
  type PaymentRecord,
  PaymentsStore,
  type ReservationMoney,
  visitOf,
} from './payments.store';
import { isClosed, kindOf, Settlement, tagsOf } from './settlement.service';

export type GuestOrigin = { ip: string; userAgent: string | null };
type Opened = { payment: PaymentRecord; money: ReservationMoney };

/**
 * #2197 客のカードの画面（/pay/:token）。ログインも会員登録も要らない。
 *
 * 【設計】
 * - カード番号は画面から決済会社へ直接行く。ここが渡すのは «その場で 1 回使う» 値だけ。
 * - 同意は «見せた文そのもの» と時刻・IP・端末を、支払いの行に残す。あとで «聞いていない» と
 *   言われたとき、店が示せるのはこれだけになる。
 */
@Injectable()
export class GuestPayService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly store: PaymentsStore,
    private readonly settlement: Settlement,
    private readonly gateways: PaymentGateways,
    private readonly stores: GuestStores,
    private readonly logger: AppLoggerService,
  ) {}

  async page(token: string, locale: string): Promise<GuestPayPage> {
    return this.view(await this.open(token), locale);
  }

  async session(
    token: string,
    locale: string,
    origin: GuestOrigin,
  ): Promise<PaySession> {
    const opened = await this.open(token);
    const { payment, money } = opened;
    if (stateOf(payment, money) !== 'open') {
      throw conflict('PAYMENT_STATE_CHANGED');
    }
    await this.agree(opened, locale, origin);
    const intent = await this.calling(payment, () => this.intentOf(payment));
    if (!intent.clientSecret) throw conflict('PAYMENT_STATE_CHANGED');
    const gateway = this.gateways.of(payment.provider);
    return {
      mode: intent.kind,
      clientSecret: intent.clientSecret,
      publishableKey: gateway.publishableKey,
      accountId: payment.accountId,
      isMock: gateway.provider === 'mock',
    };
  }

  /** 画面が «済んだ» と思ったとき・開き直したときに呼ぶ。決済会社に聞き直してから答える */
  async sync(token: string, locale: string): Promise<GuestPayPage> {
    const { payment } = await this.open(token);
    if (payment.intentId) {
      await this.calling(payment, () => this.settlement.sync(payment.id));
    }
    return this.page(token, locale);
  }

  async enterTestCard(
    token: string,
    input: z.output<typeof testCardInput>,
    locale: string,
  ): Promise<GuestPayPage> {
    const { payment, money } = await this.open(token);
    if (payment.provider !== 'mock') throw notFound('NOT_FOUND');
    if (
      !payment.intentId ||
      !payment.agreedMs ||
      stateOf(payment, money) !== 'open'
    ) {
      throw conflict('PAYMENT_STATE_CHANGED');
    }
    await this.gateways.fake.enterCard(
      {
        accountId: payment.accountId,
        kind: kindOf(payment),
        id: payment.intentId,
      },
      input.card,
      input.isAuthenticationRefused,
    );
    return this.sync(token, locale);
  }

  private async open(token: string): Promise<Opened> {
    const payment = await this.store.find(
      await whereOfGuestLink(this.transaction.db, token, 'link_token_hash'),
    );
    const money = payment && (await this.store.load(payment.reservationId));
    if (!money) throw notFound('NOT_FOUND');
    return { payment, money };
  }

  /** 入力欄の相手。まだ無ければ作る。二度押し・2 つの画面でも、同じ鍵なので 1 つしかできない */
  private async intentOf(payment: PaymentRecord): Promise<GatewayIntent> {
    const gateway = this.gateways.of(payment.provider);
    const ref = { accountId: payment.accountId, kind: kindOf(payment) };
    const isFee = payment.purpose === 'cancellation_fee';
    // 預かったカードへの請求として作った支払いには、本人認証の指定が無い。客が払う前に付ける
    const reopen = (id: string) =>
      isFee
        ? gateway.requireAuthentication({ ...ref, id })
        : gateway.retrieve({ ...ref, id });
    if (payment.intentId) return reopen(payment.intentId);
    const common = {
      accountId: payment.accountId,
      tags: tagsOf(payment),
      // 預かったカードへの請求で使った鍵とは分ける（同じ鍵で中身が違うと断られる）
      idempotencyKey: `pay_${payment.id}:${isFee ? 'link' : 'create'}`,
    };
    const intent =
      ref.kind === 'setup'
        ? await gateway.createSetup(common)
        : await gateway.createPayment({
            ...common,
            amountMinor: payment.amountMinor,
            currency: payment.currency,
            // 席が決まってから確定する。決まらなければ、請求の跡を残さずに放せる
            isManualCapture: !isFee,
          });
    const latest = await this.settlement.keepIntent(payment.id, intent);
    if (isClosed(latest)) {
      // 作っている間に、店が免除した・客が選び直した。払える状態を残さない
      await gateway.cancel({ ...ref, id: intent.id });
      throw conflict('PAYMENT_STATE_CHANGED');
    }
    // 客に渡すのは、行に書いた番号の入力欄だけ。ほかの番号で払われると、受け取ったことが残らない
    return latest.intentId === intent.id ? intent : reopen(latest.intentId!);
  }

  private async agree(
    { payment, money }: Opened,
    locale: string,
    origin: GuestOrigin,
  ): Promise<void> {
    // 先に付いた同意が正。開き直しで上書きしない
    if (payment.agreedMs !== null) return;
    const isFee = payment.purpose === 'cancellation_fee';
    const text = await this.textFor(money, payment, locale);
    const shown = policyTextLines(text).join('\n');
    const sha256 = createHash('sha256').update(shown).digest('hex');
    const now = new Date(Date.now());
    const isWritten = await this.transaction.run(async (tx) => {
      const terms: Prisma.InputJsonObject = {
        ...(payment.terms as Prisma.InputJsonObject),
        shown_text: shown,
        shown_text_sha256: sha256,
        locale,
        ip: origin.ip,
        user_agent: origin.userAgent?.slice(0, 300) ?? null,
        agreed_at: now.toISOString(),
      };
      const isUpdated = await this.store.update(tx, payment, {
        terms_snapshot: terms,
        agreed_at: now,
      });
      if (!isUpdated || isFee) return isUpdated;
      await tx.guest_consents.create({
        data: {
          store_id: money.storeId,
          reservation_id: money.reservationId,
          guest_id: money.guestId,
          kind: 'cancel_policy',
          version: payment.policyId ?? 'unknown',
          text_sha256: sha256,
          is_granted: true,
          channel: 'web',
        },
        select: { id: true },
      });
      return true;
    });
    if (!isWritten) {
      const latest = await this.store.find({ id: payment.id });
      if (latest?.agreedMs == null) throw conflict('PAYMENT_STATE_CHANGED');
    }
  }

  private async textFor(
    money: ReservationMoney,
    payment: PaymentRecord,
    locale: string,
  ): Promise<PolicyText> {
    const policyId = money.main?.policyId ?? payment.policyId;
    const row =
      policyId &&
      (await this.transaction.db.reservation_policies.findUnique({
        where: { id: policyId },
      }));
    if (!row || !money.terms) throw notFound('NOT_FOUND');
    return textOf(toPolicy(row), money.terms, {
      storeName: money.storeName,
      locale,
      visit: visitOf(money),
    });
  }

  private async view(
    { payment, money }: Opened,
    locale: string,
  ): Promise<GuestPayPage> {
    const [policy, store, courses] = await Promise.all([
      this.textFor(money, payment, locale),
      this.stores.ofReservation(this.transaction.db, money.storeId),
      this.transaction.db.reservation_courses.findMany({
        where: { reservation_id: money.reservationId },
        select: { name: true, quantity: true },
        orderBy: { id: 'asc' },
      }),
    ]);
    const { reservation, terms } = money;
    const isSetup = kindOf(payment) === 'setup';
    return {
      purpose: purposeOf(payment),
      state: stateOf(payment, money),
      kind: terms!.kind as GuestPayPage['kind'],
      store: { name: store.name || money.storeName, phone: store.phone },
      reservation: {
        status: reservation.status,
        startMs: reservation.startMs,
        serviceDate: money.serviceDate,
        timeZone: money.timeZone,
        dayEndHour: money.dayEndHour,
        partySize: reservation.partySize,
        courses,
      },
      isRequest: money.needsApproval && purposeOf(payment) === 'booking',
      dueNowMinor: isSetup ? 0 : payment.amountMinor,
      maxFeeMinor: terms!.maxFeeMinor,
      currency: payment.currency,
      policy,
      expiresMs: payment.linkExpiresMs ?? 0,
      card:
        payment.cardLast4 === null
          ? null
          : { brand: payment.cardBrand, last4: payment.cardLast4 },
      problem: problemOf(payment.failureCode),
      isMock: payment.provider === 'mock',
    };
  }

  private calling<T>(payment: PaymentRecord, work: () => Promise<T>) {
    return askGateway(work, (reason) =>
      this.logger.error('GuestPayFailed', 'GuestPay', {
        paymentId: payment.id,
        reason,
      }),
    );
  }
}

const purposeOf = (payment: PaymentRecord): PayPurpose =>
  payment.purpose === 'cancellation_fee'
    ? 'fee'
    : payment.parentId
      ? 'card'
      : 'booking';

export function stateOf(
  payment: PaymentRecord,
  money: ReservationMoney,
): PayState {
  const { reservation } = money;
  const isExpired = (payment.linkExpiresMs ?? 0) <= Date.now();
  switch (payment.status) {
    case 'pending':
    case 'requires_action': {
      if (payment.purpose === 'cancellation_fee') {
        return payment.status === 'pending'
          ? 'processing'
          : isExpired
            ? 'expired'
            : 'open';
      }
      const isWanted = ['hold', 'requested', 'confirmed'].includes(
        reservation.status,
      );
      if (isWanted) return isExpired ? 'expired' : 'open';
      return reservation.cancelReason === 'hold_expired' ? 'expired' : 'closed';
    }
    case 'processing':
      return 'processing';
    case 'card_saved':
    case 'authorized':
    case 'succeeded':
      if (payment.purpose === 'cancellation_fee') return 'done';
      if (reservation.status === 'hold') return 'processing';
      if (reservation.cancelReason === 'hold_expired') return 'expired';
      return ['cancelled', 'deleted'].includes(reservation.status)
        ? 'closed'
        : 'done';
    case 'failed':
      return 'expired';
    case 'released':
    case 'cancelled':
      return reservation.cancelReason === 'hold_expired' ? 'expired' : 'closed';
  }
}

export function problemOf(code: string | null): PayProblem | null {
  if (!code || code === 'superseded' || code === 'waived') return null;
  if (code === 'insufficient_funds') return 'insufficient_funds';
  if (code === 'expired_card') return 'expired_card';
  if (code.includes('authentication')) return 'authentication';
  return classifyFailure(code) === 'retry_later' ? 'try_again' : 'declined';
}
