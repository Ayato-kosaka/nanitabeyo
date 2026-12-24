import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { decide } from '@shared/domain/ledger/decide';
import type { ReservationAction } from '@shared/domain/reservationStatus';
import {
  type ActorContext,
  BusinessTransaction,
  type Tx,
} from '../../../core/business';
import { LedgerRepository, LedgerWriter } from '../../../core/ledger';
import { AppLoggerService } from '../../../core/logger/logger.service';
import { PaymentAccounts } from './payment-accounts';
import { type PaymentInboxCode, PaymentNotices } from './payment-notices';
import {
  classifyFailure,
  type GatewayIntent,
  GatewayRejectedError,
  GatewayUnavailableError,
  type IntentKind,
  type PaymentTags,
} from './gateway/payment-gateway';
import { PaymentGateways } from './gateway/payment-gateways';
import {
  type PaymentRecord,
  PaymentsStore,
  type ReservationMoney,
  RETRY_AFTER_MS,
  toFacts,
} from './payments.store';
import {
  FEE_CLAIM_MS,
  planSettlement,
  type SettlementStep,
} from './settlement';

const DAY = 86_400_000;
/** 客に «払ってください» と頼む期限 */
export const PAY_LINK_MS = 14 * DAY;
/** 残高不足などで断られたとき、初めの請求から何日後に試し直すか */
const RETRY_DAYS = [1, 3, 7];
/** 押さえた枠が消える前に、必ず確定か解放をする余裕 */
const CAPTURE_MARGIN_MS = DAY;
const MAX_STEPS = 12;
/** 返金の残高が足りないなど、断られたことをもう一度頼むまでの間 */
const REJECTED_RETRY_MS = 6 * 3_600_000;
const PAYMENT_ACTOR: ActorContext = { kind: 'system', job: 'payment' };

/**
 * #2197 予約 1 件のお金を «あるべき姿» に合わせる。
 *
 * 【設計】客の画面・店の画面・決済会社の通知・台帳の変化・見回りの、どこからでも同じ `settle` を呼ぶ。
 * 読む → 決める（settlement.ts）→ 1 つだけする → 読み直す、を «することが無い» まで繰り返す。
 * 決済会社はトランザクションの外で呼び、同じことを 2 回頼んでも 1 回しか効かない鍵を付ける。
 */
@Injectable()
export class Settlement {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly store: PaymentsStore,
    private readonly ledger: LedgerRepository,
    private readonly writer: LedgerWriter,
    private readonly gateways: PaymentGateways,
    private readonly accounts: PaymentAccounts,
    private readonly notices: PaymentNotices,
    private readonly logger: AppLoggerService,
  ) {}

  async settle(reservationId: string): Promise<ReservationMoney | null> {
    for (let count = 0; count < MAX_STEPS; count++) {
      const money = await this.store.load(reservationId);
      if (!money?.main) return money;
      const { step, paymentStatus } = planSettlement(
        toFacts(money, Date.now()),
      );
      if (paymentStatus !== money.reservation.paymentStatus) {
        await this.notePaymentStatus(money.storeId, reservationId);
      }
      const isProgress = step !== null && (await this.take(money, step));
      if (!isProgress) return this.finish(reservationId);
    }
    // 同じ所を回っている。黙って続けると、決済会社を呼び続ける
    this.logger.error('SettlementNotStable', 'Settlement', { reservationId });
    return this.store.load(reservationId);
  }

  /** 決まったことの «人が決めること» を受信箱から下ろす */
  private async finish(id: string): Promise<ReservationMoney | null> {
    const money = await this.store.load(id);
    if (!money) return null;
    const { fee, main } = money;
    const isFeeOpen = fee?.status === 'pending' || fee?.status === 'processing';
    const settled: PaymentInboxCode[] = [];
    if (main?.status !== 'pending') settled.push('card_again_needed');
    if (fee?.status !== 'requires_action') settled.push('pay_link_needed');
    if (
      money.reservation.paymentStatus !== 'fee_pending' ||
      isFeeOpen ||
      fee?.status === 'requires_action'
    ) {
      settled.push('fee_decision');
    }
    if (money.reservation.paymentStatus !== 'fee_failed') {
      settled.push('fee_failed');
    }
    if (!(await this.store.hasFailedRefund(money))) {
      settled.push('refund_failed');
    }
    await this.notices.clear(money, settled);
    return money;
  }

  /** 決済会社の «いまの姿» を取り直してから合わせる。通知・«済みました»・見回りが使う */
  async sync(paymentId: string): Promise<ReservationMoney | null> {
    const record = await this.refresh(paymentId);
    return record ? this.settle(record.reservationId) : null;
  }

  /**
   * 行を «いまの姿» に合わせる。読んでから書くまでに別の処理が直していたら、取り直してからもう一度書く
   * （古い姿で新しい姿を上書きしない）。
   */
  async refresh(paymentId: string): Promise<PaymentRecord | null> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const record = await this.store.find({ id: paymentId });
      if (!record?.intentId) return record;
      const intent = await this.gateways.of(record.provider).retrieve({
        accountId: record.accountId,
        kind: kindOf(record),
        id: record.intentId,
      });
      if (await this.apply(record, intent)) {
        return this.store.find({ id: paymentId });
      }
    }
    throw new GatewayUnavailableError('ROW_BUSY');
  }

  /** キャンセル料を請求する（またはもう一度試す）。結果は行と予約に残り、例外にはしない */
  async chargeFee(fee: PaymentRecord, money: ReservationMoney): Promise<void> {
    const { main } = money;
    const key = `pay_${fee.id}:create`;
    const { attempts } = await this.store.noteOperation(
      fee.id,
      'charge_fee',
      key,
      { amountMinor: fee.amountMinor },
    );
    const gateway = this.gateways.of(fee.provider);
    let intent: GatewayIntent;
    try {
      if (!main?.customerId || !main.paymentMethodId) {
        throw new GatewayRejectedError('payment_method_missing');
      }
      const ref = {
        accountId: fee.accountId,
        kind: 'payment' as const,
        id: fee.intentId!,
      };
      const current = fee.intentId ? await gateway.retrieve(ref) : null;
      intent = current
        ? // 前の返事を受け取れなかっただけで、もう通っていることがある
          current.state !== 'requires_card'
          ? current
          : await gateway.retryCharge({
              ...ref,
              paymentMethodId: main.paymentMethodId,
              idempotencyKey: `pay_${fee.id}:attempt:${attempts}`,
            })
        : await gateway.chargeSaved({
            accountId: fee.accountId,
            tags: tagsOf(fee),
            amountMinor: fee.amountMinor,
            currency: fee.currency,
            customerId: main.customerId,
            paymentMethodId: main.paymentMethodId,
            idempotencyKey: key,
          });
    } catch (error) {
      if (!(error instanceof GatewayRejectedError)) throw error;
      // カードがもう使えない。客に自分で払ってもらう
      await this.askGuest(fee, money, key, error.reason);
      return;
    }
    if (intent.state === 'succeeded' || intent.state === 'processing') {
      const isWritten = await this.apply(fee, intent, {
        status: intent.state,
        link_expires_at: new Date(Date.now()),
      });
      if (!isWritten) await this.refresh(fee.id);
      await this.store.finishOperation(key, { status: 'done' });
      return;
    }
    const retryInDays = RETRY_DAYS[attempts - 1];
    const nextAttemptMs = fee.createdMs + (retryInDays ?? 0) * DAY;
    if (
      classifyFailure(intent.failureCode) === 'retry_later' &&
      retryInDays !== undefined &&
      nextAttemptMs < claimEndMs(money)
    ) {
      await this.apply(fee, intent);
      await this.store.finishOperation(key, {
        status: 'queued',
        code: intent.failureCode ?? 'unknown',
        nextAttemptMs: Math.max(nextAttemptMs, Date.now() + RETRY_AFTER_MS),
      });
      return;
    }
    await this.apply(fee, intent);
    const latest = (await this.store.find({ id: fee.id })) ?? fee;
    await this.askGuest(latest, money, key, intent.failureCode ?? 'unknown');
  }

  /** 支払いの画面のリンクを、期限つきで開ける */
  private async askGuest(
    fee: PaymentRecord,
    money: ReservationMoney,
    key: string,
    code: string,
  ): Promise<void> {
    const linkExpiresMs = Math.min(
      Date.now() + PAY_LINK_MS,
      Math.max(claimEndMs(money), Date.now() + DAY),
    );
    const isWritten = await this.transaction.run((tx) =>
      this.store.update(tx, fee, {
        status: 'requires_action',
        failure_code: code,
        link_expires_at: new Date(linkExpiresMs),
      }),
    );
    // 同時に進んだ別の処理が先に書いた。そちらに任せる
    if (!isWritten) return;
    await this.store.finishOperation(key, { status: 'failed', code });
    await this.notices.askToPay(money, fee.id);
  }

  /** 選び直しで要らなくなった手続きをやめる。失敗しても、期限が切れれば使えなくなる */
  async abandon(record: PaymentRecord): Promise<void> {
    try {
      await this.letGo(record);
    } catch (error) {
      this.logger.warn('PaymentAbandonFailed', 'Settlement', {
        paymentId: record.id,
        name: (error as Error).name,
      });
    }
  }

  /** 1 つだけする。先へ進んだら true。待つしかないときは false */
  private async take(
    money: ReservationMoney,
    step: SettlementStep,
  ): Promise<boolean> {
    const main = money.main!;
    switch (step.do) {
      case 'accept':
        return this.accept(money, step.action);
      case 'revive':
        if (!(await this.revive(money))) {
          await this.letGo(main);
        }
        return true;
      case 'capture':
        return this.withOperation(
          main,
          'capture',
          `pay_${main.id}:capture`,
          (gateway, ref, key) =>
            gateway.capture({
              ...ref,
              amountMinor: step.amountMinor,
              idempotencyKey: key,
            }),
          step.amountMinor,
        );
      case 'cancel_main':
        return this.cancelIntent(main);
      case 'release_card':
        await this.releaseCard(main);
        return true;
      case 'refund_to':
        return this.refundTo(money, main, step.keepMinor, step.reason);
      case 'reopen':
        return this.reopen(money, main);
      case 'charge_fee': {
        const fee = await this.createFee(money, step.amountMinor, null);
        if (fee) await this.chargeFee(fee, money);
        return true;
      }
      case 'retry_fee':
        await this.chargeFee(money.fee!, money);
        return true;
      case 'cancel_fee':
        return this.cancelFee(money, money.fee!, step.isFinal);
    }
  }

  // ---- 予約を動かす ----

  private async accept(
    money: ReservationMoney,
    action: 'confirm' | 'submit',
  ): Promise<boolean> {
    const isAccepted = await this.act(money, action, 'web');
    const after = await this.store.load(money.reservationId);
    if (!isAccepted) {
      // 席の側の都合で受けられなかった。客を «登録したのに予約が無い» まま待たせない
      if (after?.reservation.status === 'hold') {
        await this.act(money, 'cancel', 'staff', 'payment_not_accepted');
      }
      return true;
    }
    const { main } = money;
    if (action === 'submit' && main?.captureBeforeMs) {
      // 枠が消える前に返事をもらう
      const limitMs = main.captureBeforeMs - CAPTURE_MARGIN_MS;
      if ((after?.requestExpiresMs ?? Infinity) > limitMs) {
        await this.note(money, { requestExpiresMs: limitMs });
      }
    }
    return true;
  }

  /** 期限切れで消えた席を取り直す。空いていなければ何もせず false */
  private async revive(money: ReservationMoney): Promise<boolean> {
    const { storeId, reservationId: id } = money;
    const { db } = this.transaction;
    const state = await this.ledger.loadState(
      db,
      storeId,
      money.serviceDate,
      await this.ledger.readSeq(db, storeId),
      [id],
    );
    const nowMs = Date.now();
    // 先に手元で当ててみる。席が無いとき «卓なし» で戻ってしまうと、客には決まったと伝わる
    const trial = decide(
      state,
      { type: 'reservation.action', id, action: 'restore' },
      {
        nowMs,
        occurredMs: nowMs,
        actor: { kind: 'system', id: null, name: null },
        channel: 'staff',
        batchId: randomUUID(),
        newId: randomUUID,
        isReplay: false,
      },
    );
    if (!trial.ok || trial.state.reservations[id]?.isUnassigned) return false;
    return this.act(money, 'restore', 'staff');
  }

  private async act(
    money: ReservationMoney,
    action: ReservationAction,
    channel: 'web' | 'staff',
    cancelReason?: string,
  ): Promise<boolean> {
    const result = await this.writer.write({
      storeId: money.storeId,
      mutationId: randomUUID(),
      serviceDate: money.serviceDate,
      command: {
        type: 'reservation.action',
        id: money.reservationId,
        action,
        ...(action === 'cancel'
          ? { cancelledBy: 'system' as const, cancelReason }
          : {}),
      },
      channel,
      actor: PAYMENT_ACTOR,
    });
    return result.outcome !== 'rejected';
  }

  /** 台帳を握ってから読み直して書く。先に読んだ値で書くと、同時に進んだ別の処理の結果を消す */
  private async notePaymentStatus(storeId: string, reservationId: string) {
    const seq = await this.transaction.run(async (tx) => {
      await this.ledger.lockStore(tx, storeId);
      const money = await this.store.load(reservationId, tx);
      if (!money) return null;
      const { paymentStatus } = planSettlement(toFacts(money, Date.now()));
      return this.writer.notePayment(tx, storeId, reservationId, {
        paymentStatus,
      });
    });
    if (seq !== null) this.writer.announce(storeId, seq);
  }

  async note(
    money: Pick<ReservationMoney, 'storeId' | 'reservationId'>,
    set: Parameters<LedgerWriter['notePayment']>[3],
  ): Promise<void> {
    const seq = await this.transaction.run((tx: Tx) =>
      this.writer.notePayment(tx, money.storeId, money.reservationId, set),
    );
    if (seq !== null) this.writer.announce(money.storeId, seq);
  }

  // ---- 決済会社に頼む ----

  private async withOperation(
    record: PaymentRecord,
    kind: 'capture' | 'cancel' | 'refund',
    key: string,
    call: (
      gateway: ReturnType<PaymentGateways['of']>,
      ref: { accountId: string; kind: 'setup' | 'payment'; id: string },
      key: string,
    ) => Promise<GatewayIntent>,
    amountMinor?: number,
  ): Promise<boolean> {
    const failure = await this.store.lastFailure(key);
    if (failure && Date.now() < failure.atMs + REJECTED_RETRY_MS) return false;
    // 断られた鍵でもう一度呼ぶと、決済会社は同じ «断り» を返し続ける。間をあけて、新しい鍵で頼む
    const callKey = failure ? `${key}:${failure.count}` : key;
    await this.store.noteOperation(record.id, kind, callKey, { amountMinor });
    const ref = {
      accountId: record.accountId,
      kind: kindOf(record),
      id: record.intentId!,
    };
    try {
      const intent = await call(
        this.gateways.of(record.provider),
        ref,
        callKey,
      );
      if (!(await this.apply(record, intent))) await this.refresh(record.id);
      await this.store.finishOperation(callKey, { status: 'done' });
      return true;
    } catch (error) {
      if (!(error instanceof GatewayRejectedError)) throw error;
      await this.store.finishOperation(callKey, {
        status: 'failed',
        code: error.reason,
      });
      this.logger.warn('PaymentOperationRejected', 'Settlement', {
        paymentId: record.id,
        kind,
        code: error.reason,
      });
      // 相手の側で先に変わっていた（枠が消えた・店が直接返した）。取り直して変わっていれば続ける
      const after = await this.refresh(record.id);
      return after !== null && isDifferent(record, after);
    }
  }

  private async cancelIntent(record: PaymentRecord): Promise<boolean> {
    if (!record.intentId) {
      await this.transaction.run((tx) =>
        this.store.update(tx, record, { status: 'cancelled' }),
      );
      return true;
    }
    return this.withOperation(
      record,
      'cancel',
      `pay_${record.id}:cancel`,
      (gateway, ref) => gateway.cancel(ref),
    );
  }

  private async letGo(record: PaymentRecord): Promise<void> {
    if (record.status === 'card_saved') await this.releaseCard(record);
    else await this.cancelIntent(record);
  }

  private async releaseCard(record: PaymentRecord): Promise<void> {
    if (record.paymentMethodId) {
      const key = `pay_${record.id}:detach`;
      await this.store.noteOperation(record.id, 'detach_card', key);
      try {
        await this.gateways.of(record.provider).detachCard({
          accountId: record.accountId,
          paymentMethodId: record.paymentMethodId,
        });
      } catch (error) {
        // 口座の接続が切れていると外せない。その口座からは、もう誰も請求できない
        if (!(error instanceof GatewayRejectedError)) throw error;
      }
      await this.store.finishOperation(key, { status: 'done' });
    }
    await this.transaction.run((tx) =>
      this.store.update(tx, record, { status: 'released' }),
    );
  }

  /** 返す額は «いくら残すか» から決める。2 回呼んでも、残す額が同じなら 1 回しか返らない */
  private async refundTo(
    money: ReservationMoney,
    main: PaymentRecord,
    keepMinor: number,
    by: 'guest' | 'store',
  ): Promise<boolean> {
    const target = main.capturedMinor - keepMinor;
    const amountMinor = target - main.refundedMinor;
    const key = `${main.refundedMinor}-${target}`;
    const refund = await this.store.openRefund(
      main.id,
      key,
      {
        amountMinor,
        reason: by === 'guest' ? 'guest_cancelled' : 'store_cancelled',
      },
      REJECTED_RETRY_MS,
    );
    if (!refund) return false;
    const isDone = await this.withOperation(
      main,
      'refund',
      `pay_${main.id}:refund_${refund.key}`,
      (gateway, ref, idempotencyKey) =>
        gateway.refund({
          ...ref,
          refundId: refund.id,
          amountMinor,
          idempotencyKey,
        }),
      amountMinor,
    );
    if (!isDone) await this.notices.askStore(money, 'refund_failed');
    return isDone;
  }

  /** 戻した予約の客に、もう一度登録してもらう行を作る。条件は前に同意したものと同じ */
  private async reopen(
    money: ReservationMoney,
    old: PaymentRecord,
  ): Promise<boolean> {
    const account = await this.accounts.forStore(money.storeId);
    if (!account?.canCharge) return false;
    const id = randomUUID();
    const sequence = money.payments.filter(
      (item) => item.purpose !== 'cancellation_fee',
    ).length;
    const isCreated = await this.transaction.run(async (tx) => {
      await this.ledger.lockStore(tx, money.storeId);
      const latest = await this.store.load(money.reservationId, tx);
      if (latest?.main?.id !== old.id) return false;
      await this.store.create(tx, {
        id,
        purpose: old.purpose,
        reservationId: money.reservationId,
        storeId: money.storeId,
        accountRowId: account.rowId,
        parentId: old.id,
        policyId: old.policyId,
        provider: account.gateway.provider,
        isLive: account.gateway.isLive,
        amountMinor: old.amountMinor,
        currency: old.currency,
        terms: old.terms as never,
        linkExpiresMs: Math.min(
          money.reservation.startMs,
          Date.now() + PAY_LINK_MS,
        ),
        sequence,
      });
      return true;
    });
    if (isCreated) await this.notices.askForCard(money, id);
    return true;
  }

  // ---- キャンセル料 ----

  /** 請求の行を作る。もう動いている請求があれば null（1 つの予約に、生きている請求は 1 つだけ） */
  async createFee(
    money: ReservationMoney,
    amountMinor: number,
    options: { requestedBy: string | null; reason?: string | null } | null,
  ): Promise<PaymentRecord | null> {
    const main = money.main!;
    const id = randomUUID();
    const isCreated = await this.transaction.run(async (tx) => {
      await this.ledger.lockStore(tx, money.storeId);
      const latest = await this.store.load(money.reservationId, tx);
      const { fee } = latest!;
      const isLive =
        fee !== null && !['failed', 'cancelled'].includes(fee.status);
      if (latest!.main?.status !== 'card_saved' || isLive) return false;
      await this.store.create(tx, {
        id,
        purpose: 'cancellation_fee',
        reservationId: money.reservationId,
        storeId: money.storeId,
        accountRowId: main.accountRowId,
        parentId: main.id,
        policyId: main.policyId,
        provider: main.provider,
        isLive: this.gateways.of(main.provider).isLive,
        amountMinor,
        currency: main.currency,
        terms: {
          requested_by: options?.requestedBy ?? null,
          reason: options?.reason ?? null,
        },
        linkExpiresMs: Date.now(),
        sequence: latest!.payments.filter(
          (item) => item.purpose === 'cancellation_fee',
        ).length,
      });
      return true;
    });
    return isCreated ? this.store.find({ id }) : null;
  }

  /** 請求を止める。止める直前に払われていたら false */
  async stopFee(fee: PaymentRecord): Promise<boolean> {
    if (fee.intentId) {
      const intent = await this.gateways.of(fee.provider).cancel({
        accountId: fee.accountId,
        kind: 'payment',
        id: fee.intentId,
      });
      if (intent.state === 'succeeded' || intent.state === 'processing') {
        await this.refresh(fee.id);
        return false;
      }
    }
    await this.store.finishOperation(`pay_${fee.id}:create`, {
      status: 'failed',
      code: 'stopped',
    });
    return true;
  }

  /** 店の人が選んだ返金。断られたら GatewayRejectedError のまま投げる */
  async refund(
    payment: PaymentRecord,
    input: { refundId: string; amountMinor: number; idempotencyKey: string },
  ): Promise<void> {
    const intent = await this.gateways.of(payment.provider).refund({
      accountId: payment.accountId,
      kind: 'payment',
      id: payment.intentId!,
      ...input,
    });
    const latest = (await this.store.find({ id: payment.id }))!;
    if (!(await this.apply(latest, intent))) await this.refresh(payment.id);
  }

  private async cancelFee(
    money: ReservationMoney,
    fee: PaymentRecord,
    isFinal: boolean,
  ): Promise<boolean> {
    // 止める前に払われていた。取り込んだ結果で、もう一度決める
    if (!(await this.stopFee(fee))) return true;
    const latest = (await this.store.find({ id: fee.id }))!;
    await this.transaction.run((tx) =>
      this.store.update(tx, latest, {
        status: isFinal ? 'failed' : 'cancelled',
        failure_code: isFinal ? 'link_expired' : 'superseded',
      }),
    );
    if (isFinal) await this.notices.askStore(money, 'fee_failed');
    return true;
  }

  private async apply(
    record: PaymentRecord,
    intent: GatewayIntent,
    extra?: Parameters<PaymentsStore['applyIntent']>[2],
  ): Promise<boolean> {
    const waiting = intent.refunds.some((refund) => refund.status === 'failed')
      ? await this.store.pendingRefunds(record.id)
      : [];
    const isWritten = await this.store.applyIntent(record, intent, extra);
    // 受け付けられた返金が、後から断られた。客にはまだ戻っていないので、店に伝える
    if (isWritten && waiting.length > 0) {
      const left = await this.store.pendingRefunds(record.id);
      if (left.length < waiting.length) {
        await this.notices.askStore(record, 'refund_failed');
      }
    }
    // 行を «払われた» に変えられるのは 1 回だけなので、知らせも 1 回だけになる
    const isJustPaid =
      isWritten &&
      record.purpose === 'cancellation_fee' &&
      record.status !== 'succeeded' &&
      intent.state === 'succeeded';
    if (isJustPaid) await this.notices.feeCharged(record);
    return isWritten;
  }
}

export const kindOf = (record: Pick<PaymentRecord, 'purpose'>): IntentKind =>
  record.purpose === 'card_guarantee' ? 'setup' : 'payment';
export const tagsOf = (record: PaymentRecord): PaymentTags => ({
  paymentId: record.id,
  reservationId: record.reservationId,
  storeId: record.storeId,
});
/** キャンセル料を請求できる最後の時刻 */
export const claimEndMs = (money: ReservationMoney) =>
  money.reservation.startMs + FEE_CLAIM_MS;
const isDifferent = (a: PaymentRecord, b: PaymentRecord) =>
  a.status !== b.status ||
  a.capturedMinor !== b.capturedMinor ||
  a.refundedMinor !== b.refundedMinor;
