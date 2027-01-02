import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { decide } from '@shared/domain/ledger/decide';
import type { ReservationAction } from '@shared/domain/reservationStatus';
import type { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  BusinessTransaction,
  type Tx,
} from '../../../core/business';
import { LedgerRepository, LedgerWriter } from '../../../core/ledger';
import { AppLoggerService } from '../../../core/logger/logger.service';
import { PaymentAccounts } from './payment-accounts';
import {
  type Announce,
  type PaymentInboxCode,
  PaymentNotices,
} from './payment-notices';
import {
  classifyFailure,
  GatewayAccountHiddenError,
  type GatewayIntent,
  GatewayRejectedError,
  GatewayUnavailableError,
  type IntentKind,
  type PaymentTags,
} from './gateway/payment-gateway';
import { PaymentGateways } from './gateway/payment-gateways';
import {
  isDueRefund,
  MAX_TRIES,
  type PaymentRecord,
  PaymentsStore,
  refundKey,
  type ReservationMoney,
  RETRY_AFTER_MS,
  SUPERSEDED,
  toFacts,
  WAIVED,
  type WaitingRefund,
} from './payments.store';
import {
  dueFee,
  LIVE,
  FEE_CLAIM_MS,
  OPEN_STATUSES,
  planSettlement,
  refundDue,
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
/** 店の残高が足りないなど、断られたことをもう一度頼むまでの間 */
export const REJECTED_RETRY_MS = 6 * 3_600_000;
/** 口座の接続が切れ、結果が分からないままこれだけたったら、店に接続の確認を頼む */
const ASK_TO_RECONNECT_MS = DAY;
const PAYMENT_ACTOR: ActorContext = { kind: 'system', job: 'payment' };
/** 請求の返事。intent が null なのは、請求を受け付けてもらえなかったとき */
type ChargeAnswer = { intent: GatewayIntent | null; code: string | null };
type RefundTarget = Pick<PaymentRecord, 'id' | 'storeId' | 'reservationId'>;
type FeeOptions = {
  requestedBy: string | null;
  reason?: string | null;
  /** 決まりによる自動の請求。店の行を握ってから、まだ自動で請求する所かを確かめる */
  isAutomatic?: boolean;
  waiver?: { waived_by: string | null; waived_reason: string | null };
  /** 行を作るのと同じトランザクションで書く（操作の記録） */
  alongside?: (tx: Tx, id: string) => Promise<void>;
};

/**
 * #2197 予約 1 件のお金を «あるべき姿» に合わせる。
 *
 * 【設計】客の画面・店の画面・決済会社の通知・台帳の変化・見回りの、どこからでも同じ `settle` を呼ぶ。
 * 読む → 決める（settlement.ts）→ 1 つだけする → 読み直す、を «することが無い» まで繰り返す。
 * 決済会社はトランザクションの外で呼び、同じことを 2 回頼んでも 1 回しか効かない鍵を付ける。
 *
 * お金が動く頼みの結果は «実行された»«断られた»«分からない» の 3 つに分ける。分からないもの（届かない・返事が来ない・
 * 口座が見えない）は GatewayUnavailableError のまま投げ、失敗と書かず、客にも店にも頼まない。見回りが «いまの姿» を
 * 取り直し、確かめられた後に続ける（#2363）。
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
      const { step, paymentStatus } = planOf(money);
      if (paymentStatus !== money.reservation.paymentStatus) {
        await this.commit(money.storeId, (tx) =>
          this.notePaymentStatus(tx, reservationId),
        );
      }
      const isProgress = step !== null && (await this.take(money, step));
      if (!isProgress) return this.finish(reservationId);
    }
    // 同じ所を回っている。黙って続けると、決済会社を呼び続ける
    this.logger.error('SettlementNotStable', 'Settlement', { reservationId });
    return this.store.load(reservationId);
  }

  /** #2393 キャンセル料を受け取った後に、対象の予約ではなくなった。返金するかは店の人が決める */
  private async askRefund(tx: Tx, id: string): Promise<Announce[]> {
    const money = await this.store.load(id, tx);
    if (!money?.fee || !isRefundUndecided(money)) return [];
    // 来店を登録したときの案内が、同じ返金の要否を尋ねている。その後に店舗都合でキャンセルしたら、答えが変わるので、もう一度尋ねる
    const { status, cancelledMs } = money.reservation;
    const sinceMs = status === 'cancelled' ? cancelledMs : null;
    if (await this.notices.hasAsked(tx, money, 'fee_after_arrival', sinceMs))
      return [];
    return [
      // 確定のまま «返金しない» と決めた後に店舗都合でキャンセルしたら、もう一度尋ねる
      await this.notices.askStoreOnce(tx, money, 'refund_decision', {
        paymentId: money.fee.id,
        isCancelled: money.reservation.status === 'cancelled',
      }),
    ];
  }

  /**
   * #2399 口座の接続が切れていて、請求・返金の結果を確かめられない。見回りが «つながらない» たびに呼ぶ。
   * 1 日たっても分からなければ、頼んだこと 1 つにつき 1 回だけ、店に接続の確認を頼む
   */
  async askToReconnect({
    storeId,
    reservationId,
  }: Pick<ReservationMoney, 'storeId' | 'reservationId'>): Promise<void> {
    await this.commit(storeId, async (tx) => {
      const unknown = await this.store.unknownOperations(
        reservationId,
        ASK_TO_RECONNECT_MS,
        tx,
      );
      const late = unknown.find(
        (row) => Date.now() >= sentSinceMs(row) + ASK_TO_RECONNECT_MS,
      );
      if (!late) return null;
      return [
        await this.notices.askStoreOnce(
          tx,
          { storeId, reservationId },
          'payment_account_disconnected',
          { operationId: late.id },
        ),
      ];
    });
  }

  /** 決まったことの «人が決めること» を受信箱から下ろす */
  private async finish(id: string): Promise<ReservationMoney | null> {
    const money = await this.store.load(id);
    if (!money) return null;
    if (isRefundUndecided(money)) {
      await this.commit(money.storeId, (tx) => this.askRefund(tx, id));
    }
    await this.notices.clear(money, async (tx) => {
      const latest = await this.store.load(id, tx);
      return latest ? this.settledCodes(latest, tx) : [];
    });
    return money;
  }

  private async settledCodes(
    money: ReservationMoney,
    tx: Tx,
  ): Promise<PaymentInboxCode[]> {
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
    if (!(await this.store.hasFailedRefund(money, tx))) {
      settled.push('refund_failed');
    }
    if (!isRefundUndecided(money)) settled.push('refund_decision');
    // 店が答えた・決着した申し立てに、«期限までに回答してください» を残さない
    if (!(await this.store.hasDisputeToAnswer(money.reservationId, tx))) {
      settled.push('disputed');
    }
    const unknown = await this.store.unknownOperations(
      money.reservationId,
      ASK_TO_RECONNECT_MS,
      tx,
    );
    if (unknown.length === 0) settled.push('payment_account_disconnected');
    return settled;
  }

  /**
   * 決済会社の «いまの姿» を取り直してから合わせる。通知・«済みました»・見回りが使う。
   * `intentId` は通知が言ってきた番号。こちらが番号を書き留める前でも、その姿を写せる
   */
  async sync(
    paymentId: string,
    intentId?: string,
  ): Promise<ReservationMoney | null> {
    const record = await this.refresh(paymentId, intentId);
    return record ? this.settle(record.reservationId) : null;
  }

  /**
   * 行を «いまの姿» に合わせる。読んでから書くまでに別の処理が直していたら、取り直してからもう一度書く
   * （古い姿で新しい姿を上書きしない）。
   */
  async refresh(
    paymentId: string,
    intentId?: string,
  ): Promise<PaymentRecord | null> {
    for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
      const record = await this.store.find({ id: paymentId });
      const id = record?.intentId ?? intentId;
      if (!record || !id) return record;
      const intent = await this.gateways.of(record.provider).retrieve({
        accountId: record.accountId,
        kind: kindOf(record),
        id,
      });
      if (await this.apply(record, intent)) {
        return this.store.find({ id: paymentId });
      }
    }
    throw new GatewayUnavailableError('ROW_BUSY');
  }

  /**
   * キャンセル料を請求する（またはもう一度試す）。結果は行と予約に残り、断られても例外にはしない。
   * ほかの処理が送っている途中・免除や取りやめの後なら、何も送らない
   */
  async chargeFee(fee: PaymentRecord, money: ReservationMoney): Promise<void> {
    const claim = await this.transaction.run(async (tx) => {
      await this.ledger.lockStore(tx, fee.storeId);
      const latest = await this.store.load(fee.reservationId, tx);
      if (latest?.fee?.id !== fee.id || latest.fee.status !== 'pending') {
        return null;
      }
      if (!isOwed(latest)) return null;
      const attempts = await this.store.claimCharge(tx, chargeKey(fee));
      return attempts === null ? null : { fee: latest.fee, attempts };
    });
    if (!claim) return;
    const { attempts } = claim;
    const reply = await this.askCharge(claim.fee, money.main, attempts);
    if (reply) await this.noteCharge(reply.fee, reply.answer, attempts);
  }

  /**
   * 預かったカードへの請求を頼む。断られても例外にせず、返事として返す。ほかの処理が終わらせていれば null。
   * 支払いを作り、番号を書き留めてから、お金を動かす。途中で止まると、作っただけの支払いが決済会社に残ることがあるが、
   * 請求するのは行に番号を書いた 1 つだけなので、2 回受け取ることは無い
   */
  private async askCharge(
    fee: PaymentRecord,
    main: PaymentRecord | null,
    attempts: number,
  ): Promise<{ fee: PaymentRecord; answer: ChargeAnswer } | null> {
    const { customerId, paymentMethodId } = main ?? {};
    if (!customerId || !paymentMethodId) {
      return { fee, answer: { intent: null, code: 'payment_method_missing' } };
    }
    const gateway = this.gateways.of(fee.provider);
    if (!fee.intentId) {
      try {
        const intent = await gateway.createCharge({
          accountId: fee.accountId,
          tags: tagsOf(fee),
          amountMinor: fee.amountMinor,
          currency: fee.currency,
          customerId,
          idempotencyKey: chargeKey(fee),
        });
        fee = await this.keepIntent(fee.id, intent);
      } catch (error) {
        return { fee, answer: refusalOf(error) };
      }
      if (fee.status !== 'pending') return null;
    }
    const ref = {
      accountId: fee.accountId,
      kind: 'payment' as const,
      id: fee.intentId!,
    };
    // 前の返事を受け取れなかっただけで、もう答えが出ていることがある
    const current = await gateway.retrieve(ref);
    const isAnswered =
      current.state !== 'requires_card' ||
      (attempts === 1 && current.failureCode !== null);
    if (isAnswered) return { fee, answer: answerOf(current) };
    try {
      const intent = await gateway.chargeSaved({
        ...ref,
        paymentMethodId,
        idempotencyKey: `pay_${fee.id}:attempt:${attempts}`,
      });
      return { fee, answer: answerOf(intent) };
    } catch (error) {
      const refusal = refusalOf(error);
      // 断りの理由からは、客がまだ払えるかどうかが分からない（取り消した支払いも、試し直すと断られる）。
      // 終わった支払いなら、いまの姿を返事にする
      const latest = await gateway.retrieve(ref);
      return { fee, answer: isOver(latest) ? answerOf(latest) : refusal };
    }
  }

  /**
   * 作った支払いの番号を書き留め、いまの行を返す。先に別の番号が付いていれば、そちらを使う。終わった行には書かない。
   * お金が動く入口（預かったカードへの請求・客の入力欄）は、この後にだけ開く。番号があれば、返事が届かなくても
   * «いまの姿» を確かめられる
   */
  async keepIntent(id: string, intent: GatewayIntent): Promise<PaymentRecord> {
    for (let count = 0; count < MAX_TRIES; count++) {
      const record = (await this.store.find({ id }))!;
      if (record.intentId || isClosed(record)) return record;
      await this.apply(record, intent);
    }
    throw new GatewayUnavailableError('ROW_BUSY');
  }

  /** 請求の返事を、次にすること・客への連絡と一緒に残す */
  private async noteCharge(
    fee: PaymentRecord,
    { intent, code }: ChargeAnswer,
    attempts: number,
  ): Promise<void> {
    for (let count = 0; count < MAX_TRIES; count++) {
      const isWritten = await this.commit(fee.storeId, async (tx) => {
        const next = await this.afterCharge(
          tx,
          fee,
          { intent, code },
          attempts,
        );
        const announces = intent
          ? await this.writeIntent(tx, fee, intent, { set: next.set })
          : (await this.store.update(tx, fee, next.set))
            ? []
            : null;
        if (!announces) return null;
        await this.store.finishOperation(chargeKey(fee), next.operation, tx);
        if (next.isAsking) {
          announces.push(await this.notices.askToPay(tx, fee, fee.id));
        }
        return announces;
      });
      if (isWritten) return;
      // 返事を待つ間に、決済会社の通知が先に書いた。読み直し、いまの姿を取り直してから書く
      fee = (await this.store.find({ id: fee.id }))!;
      if (fee.status !== 'pending') {
        await this.refresh(fee.id, intent?.id);
        await this.store.finishOperation(chargeKey(fee), { status: 'done' });
        return;
      }
      if (intent) {
        ({ intent, code } = answerOf(
          await this.gateways.of(fee.provider).retrieve({
            accountId: fee.accountId,
            kind: 'payment',
            id: intent.id,
          }),
        ));
      }
    }
    throw new GatewayUnavailableError('ROW_BUSY');
  }

  /** 通った → 終わり。時間をおけば通る断り → 日をあけて試す。ほか → 客に自分で払ってもらう */
  private async afterCharge(
    tx: Tx,
    fee: PaymentRecord,
    { intent, code }: ChargeAnswer,
    attempts: number,
  ): Promise<{
    set: Prisma.paymentsUpdateManyMutationInput;
    operation: Parameters<PaymentsStore['finishOperation']>[1];
    isAsking?: boolean;
  }> {
    const nowMs = Date.now();
    if (intent?.state === 'succeeded' || intent?.state === 'processing') {
      return {
        set: { status: intent.state, link_expires_at: new Date(nowMs) },
        operation: { status: 'done' },
      };
    }
    const reason = code ?? 'unknown';
    const money = (await this.store.load(fee.reservationId, tx))!;
    // 返事を待つ間に予約が戻った・支払いがやめられた。もう客に頼まない（行は settle が片付ける）
    if (intent?.state === 'cancelled' || !isOwed(money)) {
      return { set: {}, operation: { status: 'failed', code: reason } };
    }
    const claimUntilMs = claimEndMs(money);
    const retryInDays = RETRY_DAYS[attempts - 1];
    const nextAttemptMs = fee.createdMs + (retryInDays ?? 0) * DAY;
    if (
      intent &&
      classifyFailure(code) === 'retry_later' &&
      retryInDays !== undefined &&
      nextAttemptMs < claimUntilMs
    ) {
      return {
        set: {},
        operation: {
          status: 'queued',
          code: reason,
          nextAttemptMs: Math.max(nextAttemptMs, nowMs + RETRY_AFTER_MS),
        },
      };
    }
    // 支払いの画面のリンクを、期限つきで開ける
    const linkExpiresMs = Math.min(
      nowMs + PAY_LINK_MS,
      Math.max(claimUntilMs, nowMs + DAY),
    );
    return {
      set: {
        status: 'requires_action',
        failure_code: reason,
        link_expires_at: new Date(linkExpiresMs),
      },
      operation: { status: 'failed', code: reason },
      isAsking: true,
    };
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
        return this.refundByRule(money, main);
      case 'reopen':
        return this.reopen(money, main);
      case 'charge_fee': {
        const fee = await this.createFee(money, step.amountMinor, {
          requestedBy: null,
          isAutomatic: true,
        });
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
    const { main } = money;
    const limitMs =
      action === 'submit' && main?.captureBeforeMs
        ? main.captureBeforeMs - CAPTURE_MARGIN_MS
        : null;
    const announces: Announce[] = [];
    const isAccepted = await this.act(money, action, 'web', {
      alongside: async (tx) => {
        announces.length = 0;
        if (limitMs === null) return;
        const after = await this.store.load(money.reservationId, tx);
        // 枠が消える前に返事をもらう
        if ((after?.requestExpiresMs ?? Infinity) > limitMs) {
          announces.push(
            await this.note(tx, money, { requestExpiresMs: limitMs }),
          );
        }
      },
    });
    for (const announce of announces) announce();
    if (!isAccepted) {
      // 席の側の都合で受けられなかった。客を «登録したのに予約が無い» まま待たせない
      const after = await this.store.load(money.reservationId);
      if (after?.reservation.status === 'hold') {
        await this.act(money, 'cancel', 'staff', {
          cancelReason: 'payment_not_accepted',
        });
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
    options: {
      cancelReason?: string;
      alongside?: (tx: Tx) => Promise<void>;
    } = {},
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
          ? {
              cancelledBy: 'system' as const,
              cancelReason: options.cancelReason,
            }
          : {}),
      },
      channel,
      actor: PAYMENT_ACTOR,
      alongside: options.alongside,
    });
    return result.outcome !== 'rejected';
  }

  /** 台帳を握ってから読み直して書く。先に読んだ値で書くと、同時に進んだ別の処理の結果を消す */
  private async notePaymentStatus(
    tx: Tx,
    reservationId: string,
  ): Promise<Announce[]> {
    const money = await this.store.load(reservationId, tx);
    if (!money?.main) return [];
    const { paymentStatus } = planOf(money);
    return [await this.note(tx, money, { paymentStatus })];
  }

  /** 予約に «お金の状態・期限・申し立て中» を書く */
  async note(
    tx: Tx,
    {
      storeId,
      reservationId,
    }: Pick<ReservationMoney, 'storeId' | 'reservationId'>,
    set: Parameters<LedgerWriter['notePayment']>[3],
  ): Promise<Announce> {
    const seq = await this.writer.notePayment(tx, storeId, reservationId, set);
    return () => {
      if (seq !== null) this.writer.announce(storeId, seq);
    };
  }

  // ---- 決済会社に頼む ----

  private async withOperation(
    record: PaymentRecord,
    kind: 'capture' | 'cancel',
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
    const attempts = await this.store.noteOperation(record.id, kind, callKey, {
      amountMinor,
    });
    if (attempts > 1) {
      // 前に頼んだ結果が分からない。もう済んでいれば、頼み直さない
      const latest = (await this.refresh(record.id))!;
      if (isDifferent(record, latest)) {
        await this.store.finishOperation(callKey, { status: 'done' });
        return true;
      }
      record = latest;
    }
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
      const isWritten = await this.transaction.run((tx) =>
        this.store.update(tx, record, { status: 'cancelled' }),
      );
      if (isWritten) return true;
      // その間に客が手続きを進めた。番号が付いていれば、決済会社の側もやめる
      const latest = await this.store.find({ id: record.id });
      return latest && isOpen(latest) ? this.cancelIntent(latest) : true;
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
        const isGone =
          error instanceof GatewayRejectedError ||
          error instanceof GatewayAccountHiddenError;
        if (!isGone) throw error;
      }
      await this.store.finishOperation(key, { status: 'done' });
    }
    await this.transaction.run((tx) =>
      this.store.update(tx, record, { status: 'released' }),
    );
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
    await this.commit(money.storeId, async (tx) => {
      const latest = await this.store.load(money.reservationId, tx);
      if (latest?.main?.id !== old.id) return null;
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
      return [await this.notices.askForCard(tx, money, id)];
    });
    return true;
  }

  // ---- 返金 ----

  /**
   * 決まりどおりの返金。結果が分からない返金があるうちは、額を決めない（合わせて返しすぎる）。
   * 額は店の行を握ってから決め直すので、同時に 2 つの処理が来ても 1 件しか開かない
   */
  private async refundByRule(
    money: ReservationMoney,
    main: PaymentRecord,
  ): Promise<boolean> {
    const resumed = await this.resumeRefunds(main);
    if (resumed !== 'none') return resumed === 'done';
    const opened = await this.transaction.run(async (tx) => {
      await this.ledger.lockStore(tx, money.storeId);
      const latest = (await this.store.load(money.reservationId, tx))!;
      const due = refundDue(toFacts(latest, Date.now()));
      const waiting = await this.store.waitingRefunds(main.id, tx);
      // その間に、予約か返金が変わった。初めから決め直す
      if (!due || latest.main?.id !== main.id || waiting.length > 0) {
        return 'changed' as const;
      }
      return this.store.openDueRefund(tx, main.id, due, {
        retryAfterMs: REJECTED_RETRY_MS,
        decidedMs: latest.reservation.cancelledMs,
      });
    });
    if (opened === 'changed') return true;
    if (!opened) return false;
    await this.sendRefund(main, opened);
    return true;
  }

  /**
   * 返金を 1 件頼む。断られたら、行を «失敗» にする。店はその場でも、後からでも、新しい返金を頼める。
   * `isWatched` は、店の人が画面で結果を見ているとき。受信箱には置かない
   */
  async sendRefund(
    payment: RefundTarget,
    refund: WaitingRefund,
    { isWatched = false } = {},
  ): Promise<void> {
    const key = refundKey(payment.id, refund.id);
    // 版は頼む前に読む。後から読むと、その間に終わった別の返金の合計を、古い返事で消す
    const latest = (await this.store.find({ id: payment.id }))!;
    let intent: GatewayIntent;
    try {
      intent = await this.gateways.of(latest.provider).refund({
        accountId: latest.accountId,
        kind: 'payment',
        id: latest.intentId!,
        refundId: refund.id,
        amountMinor: refund.amountMinor,
        idempotencyKey: key,
      });
    } catch (error) {
      if (!(error instanceof GatewayRejectedError)) throw error;
      await this.noteRefusal(payment, refund, error.reason, isWatched);
      return;
    }
    const watchedRefundId = isWatched ? refund.id : null;
    if (!(await this.apply(latest, intent, watchedRefundId))) {
      await this.refresh(latest.id);
    }
    await this.store.finishOperation(key, { status: 'done' });
  }

  private async noteRefusal(
    payment: RefundTarget,
    refund: WaitingRefund,
    reason: string,
    isWatched: boolean,
  ): Promise<void> {
    this.logger.warn('PaymentRefundRejected', 'Settlement', {
      paymentId: payment.id,
      refundId: refund.id,
      code: reason,
    });
    // 店が決済会社の画面で先に返していても断られる。取り直してから、店に頼むかを決める
    await this.refresh(payment.id);
    await this.commit(payment.storeId, async (tx) => {
      const isRefused = await this.store.refuseRefund(tx, refund.id);
      await this.store.finishOperation(
        refundKey(payment.id, refund.id),
        isRefused ? { status: 'failed', code: reason } : { status: 'done' },
        tx,
      );
      const isStoreNeeded =
        isRefused && !isWatched && (await this.isDue(tx, payment, refund));
      return isStoreNeeded
        ? [await this.notices.askStore(tx, payment, 'refund_failed')]
        : [];
    });
  }

  /**
   * 結果が分からない返金（返事が届かない・送る前に止まった）を終わらせる。決まりどおりの返金も、店の人が選んだ返金も同じ。
   * 'waiting' = ほかの処理が返事を待っているものが残っている
   */
  async resumeRefunds(
    payment: RefundTarget,
  ): Promise<'none' | 'done' | 'waiting'> {
    const waiting = await this.store.waitingRefunds(payment.id);
    let left = 0;
    for (const refund of waiting) {
      if (!(await this.resumeRefund(payment, refund))) left += 1;
    }
    if (left > 0) return 'waiting';
    return waiting.length > 0 ? 'done' : 'none';
  }

  /**
   * 番を取れたときだけ扱う。決済会社は鍵を 1 日ほどで忘れるので、先に «いまの姿» を取り直し、返っていないことを確かめる
   * （取り直せなければ例外のまま止まる。確かめられないまま送り直しても、やめても、合わせて 2 回返すことがある）。
   * 確かめた後、いまも返すことになっていれば同じ鍵で送り直し、なっていなければやめる。ほかの処理が扱っていれば false
   */
  private async resumeRefund(
    payment: RefundTarget,
    refund: WaitingRefund,
  ): Promise<boolean> {
    const key = refundKey(payment.id, refund.id);
    const isOurs = await this.transaction.run(async (tx) => {
      await this.ledger.lockStore(tx, payment.storeId);
      return this.store.claimRefund(tx, payment.id, refund);
    });
    if (!isOurs) return false;
    await this.refresh(payment.id);
    const next = await this.transaction.run(async (tx) => {
      await this.ledger.lockStore(tx, payment.storeId);
      const waiting = await this.store.waitingRefunds(payment.id, tx);
      if (!waiting.some(({ id }) => id === refund.id)) {
        await this.store.finishOperation(key, { status: 'done' }, tx);
        return 'done' as const;
      }
      if (await this.isDue(tx, payment, refund)) return 'send' as const;
      await this.store.refuseRefund(tx, refund.id);
      await this.store.finishOperation(
        key,
        { status: 'failed', code: 'not_due' },
        tx,
      );
      return 'done' as const;
    });
    if (next === 'send') await this.sendRefund(payment, refund);
    return true;
  }

  private async isDue(
    tx: Tx,
    { id, reservationId }: RefundTarget,
    { dueKey }: WaitingRefund,
  ): Promise<boolean> {
    return isDueRefund(id, dueKey, (await this.store.load(reservationId, tx))!);
  }

  // ---- キャンセル料 ----

  /**
   * 請求の行を作る。もう動いている請求か免除がある・請求額が無くなっていれば null
   * （1 つの予約に、生きている請求は 1 つだけ）。
   * 送る予定も一緒に残すので、作った直後に止まっても、見回りが続きをする。
   * `waiver` は «請求しないと決めた» 記録だけを残すとき。一度も請求できる状態にしない
   */
  async createFee(
    money: ReservationMoney,
    amountMinor: number,
    options: FeeOptions | null,
  ): Promise<PaymentRecord | null> {
    const main = money.main!;
    const id = randomUUID();
    const isCreated = await this.commit(money.storeId, async (tx) => {
      const latest = (await this.store.load(money.reservationId, tx))!;
      const { fee } = latest;
      const isLive =
        fee !== null && !['failed', 'cancelled'].includes(fee.status);
      const isWaived =
        fee?.status === 'cancelled' && fee.failureCode === WAIVED;
      if (latest.main?.status !== 'card_saved' || isLive || isWaived) {
        return null;
      }
      // 画面を開いた後に、ほかの人が無断キャンセルを取り消した。請求も免除も残さない
      if (!isOwed(latest)) return null;
      if (options?.isAutomatic && planOf(latest).step?.do !== 'charge_fee') {
        return null;
      }
      const waiver = options?.waiver;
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
        ...(waiver ? { status: 'cancelled', failureCode: WAIVED } : {}),
        amountMinor,
        currency: main.currency,
        terms: {
          requested_by: options?.requestedBy ?? null,
          reason: options?.reason ?? null,
          ...waiver,
        },
        linkExpiresMs: Date.now(),
        sequence: latest.payments.filter(
          (item) => item.purpose === 'cancellation_fee',
        ).length,
      });
      if (!waiver) {
        await this.store.queueCharge(tx, id, chargeKey({ id }), amountMinor);
      }
      await options?.alongside?.(tx, id);
      return [];
    });
    return isCreated ? this.store.find({ id }) : null;
  }

  /**
   * 請求をやめる。やめる番を控えに残してから決済会社に頼むので、見回りの試し直しと重ならない。
   * `alongside` は、やめたことを行に書いた後に、同じトランザクションで呼ぶ。
   * 'ended' = もう払われていた・ほかの処理が終わらせた、
   * 'sending' = 請求の返事を待っている途中で、通ったかどうかがまだ分からない
   */
  async closeFee(
    fee: Pick<PaymentRecord, 'id' | 'storeId'>,
    set: (latest: PaymentRecord) => Prisma.paymentsUpdateManyMutationInput,
    alongside: (tx: Tx) => Promise<Announce[]>,
  ): Promise<'closed' | 'ended' | 'sending'> {
    for (let count = 0; count < MAX_TRIES; count++) {
      const known = await this.transaction.run(async (tx) => {
        await this.ledger.lockStore(tx, fee.storeId);
        await this.store.postponeCharge(tx, chargeKey(fee));
        return (await this.store.find({ id: fee.id }, tx))!;
      });
      // 終わった請求には書かない。免除の記録を «期限切れ» で上書きしない
      if (!isOpen(known)) return 'ended';
      if (isSending(known)) return 'sending';
      // 客に送ったリンクが生きていると、やめた後に払えてしまう
      if (known.intentId) {
        const intent = await this.gateways.of(known.provider).cancel({
          accountId: known.accountId,
          kind: 'payment',
          id: known.intentId,
        });
        if (intent.state === 'succeeded' || intent.state === 'processing') {
          await this.refresh(known.id);
          return 'ended';
        }
      }
      const isClosed = await this.commit(known.storeId, async (tx) => {
        const latest = (await this.store.find({ id: fee.id }, tx))!;
        // 調べてからここまでに、請求が始まった・客が払い始めた。初めから調べ直す
        if (latest.lockNo !== known.lockNo || isSending(latest)) return null;
        if (!(await this.store.update(tx, latest, set(latest)))) return null;
        await this.store.finishOperation(
          chargeKey(latest),
          { status: 'failed', code: 'stopped' },
          tx,
        );
        return alongside(tx);
      });
      if (isClosed) return 'closed';
    }
    throw new GatewayUnavailableError('ROW_BUSY');
  }

  private async cancelFee(
    money: ReservationMoney,
    fee: PaymentRecord,
    isFinal: boolean,
  ): Promise<boolean> {
    const result = await this.closeFee(
      fee,
      () => (isFinal ? LINK_EXPIRED : NOT_OWED),
      async (tx) =>
        isFinal ? [await this.notices.askStore(tx, money, 'fee_failed')] : [],
    );
    // 払われていた・免除されていたら、その結果でもう一度決める。返事を待っている間は、返事を受け取った側が続きをする
    return result !== 'sending';
  }

  /**
   * 決済会社の «いまの姿» を行に写す。その結果で要る連絡も、同じトランザクションで積む。
   * 読んだときから誰かが直していたら false。`watchedRefundId` は、店の人が画面で結果を見ている返金
   */
  apply(
    record: PaymentRecord,
    intent: GatewayIntent,
    watchedRefundId: string | null = null,
  ): Promise<boolean> {
    return this.commit(record.storeId, (tx) =>
      this.writeIntent(tx, record, intent, { watchedRefundId }),
    );
  }

  private async writeIntent(
    tx: Tx,
    record: PaymentRecord,
    intent: GatewayIntent,
    {
      set,
      watchedRefundId = null,
    }: {
      set?: Parameters<PaymentsStore['applyIntent']>[3];
      watchedRefundId?: string | null;
    },
  ): Promise<Announce[] | null> {
    const closing = await this.closingOf(tx, record, intent);
    const isExpired = closing === LINK_EXPIRED;
    const applied = await this.store.applyIntent(
      tx,
      record,
      intent,
      closing ?? set,
    );
    if (!applied) return null;
    const isFee = record.purpose === 'cancellation_fee';
    // 予約の側も一緒に書く。分けると、間で止まったときに «請求していない» と見えたまま残る
    const announces = await this.notePaymentStatus(tx, record.reservationId);
    if (isExpired) {
      announces.push(await this.notices.askStore(tx, record, 'fee_failed'));
    }
    // 決済会社の側で先に終わった。見回りが、終わった請求を試し直しの予定として拾い続けないようにする
    if (isFee && record.status === 'pending' && isOver(intent)) {
      await this.store.finishOperation(
        chargeKey(record),
        { status: 'done' },
        tx,
      );
    }
    // 頼んだ返金が断られた。客にはまだ戻っていないので、店に伝える
    if (applied.refusedRefundIds.some((id) => id !== watchedRefundId)) {
      announces.push(await this.notices.askStore(tx, record, 'refund_failed'));
    }
    // 行が «払われた» に変わるのは 1 回だけなので、連絡も支払いごとに 1 回だけになる。通知が先に写したときも同じ
    if (applied.isPaid && isFee) {
      announces.push(await this.notices.feeCharged(tx, record));
      announces.push(...(await this.askRefund(tx, record.reservationId)));
    }
    return announces;
  }

  /**
   * こちらが請求をやめた後、行に書く前に止まった・取り消しの通知が先に届いた。やめた理由を、通知を受けた側が残す。
   * «やめた» とだけ写すと、期限切れは店に伝わらず、取りやめは «店が取り消した» と見分けられない
   */
  private async closingOf(
    tx: Tx,
    record: PaymentRecord,
    intent: GatewayIntent,
  ): Promise<typeof LINK_EXPIRED | typeof NOT_OWED | null> {
    if (
      record.purpose !== 'cancellation_fee' ||
      !isOpen(record) ||
      intent.state !== 'cancelled'
    ) {
      return null;
    }
    const money = await this.store.load(record.reservationId, tx);
    if (money?.fee?.id !== record.id) return null;
    const { step } = planOf(money);
    if (step?.do !== 'cancel_fee') return null;
    return step.isFinal ? LINK_EXPIRED : NOT_OWED;
  }

  /**
   * 店の行を握ってから書く。連絡は、確定した後に送り始める。
   * 読んだときから変わっていたら、何も書かずに null を返す（書いた後に null を返すと、書いた分だけが残る）
   */
  async commit(
    storeId: string,
    work: (tx: Tx) => Promise<Announce[] | null>,
  ): Promise<boolean> {
    const announces = await this.transaction.run(async (tx) => {
      await this.ledger.lockStore(tx, storeId);
      return work(tx);
    });
    for (const announce of announces ?? []) announce();
    return announces !== null;
  }
}

export const kindOf = (record: Pick<PaymentRecord, 'purpose'>): IntentKind =>
  record.purpose === 'card_guarantee' ? 'setup' : 'payment';
export const tagsOf = (record: PaymentRecord): PaymentTags => ({
  paymentId: record.id,
  reservationId: record.reservationId,
  storeId: record.storeId,
});
const chargeKey = (fee: Pick<PaymentRecord, 'id'>) => `pay_${fee.id}:create`;
const LINK_EXPIRED = { status: 'failed', failure_code: 'link_expired' };
const NOT_OWED = { status: 'cancelled', failure_code: SUPERSEDED };
const isOpen = ({ status }: Pick<PaymentRecord, 'status'>) =>
  OPEN_STATUSES.includes(status);
/** こちらでやめた・期限が切れた。この行では、もう払えない */
export const isClosed = ({ status }: Pick<PaymentRecord, 'status'>) =>
  status === 'cancelled' || status === 'failed';
/** 決済会社の側で、もうカードの入力も試し直しも受け付けない */
const isOver = ({ state }: GatewayIntent) =>
  state === 'succeeded' || state === 'processing' || state === 'cancelled';
/** 請求を決済会社に送り、まだ返事を残していない */
const isSending = (fee: PaymentRecord) =>
  fee.status === 'pending' && fee.isSending;
const planOf = (money: ReservationMoney) =>
  planSettlement(toFacts(money, Date.now()));
/** いまの予約の姿で、請求できるキャンセル料があるか */
const isOwed = (money: ReservationMoney) =>
  (dueFee(toFacts(money, Date.now()))?.feeMinor ?? 0) > 0;
/**
 * 受け取ったキャンセル料があるのに、いまの予約はキャンセル料の対象ではなく、店がまだ 1 円も返していない。
 * 店舗都合のキャンセルのほかに、#2405 請求の途中で無断キャンセルを取り消した予約も当たる
 */
const isRefundUndecided = ({ reservation, fee }: ReservationMoney) =>
  fee?.status === 'succeeded' &&
  fee.refundedMinor === 0 &&
  (reservation.status === 'cancelled'
    ? (reservation.cancelledBy ?? 'store') === 'store'
    : LIVE.has(reservation.status));
/** いまの頼みを初めに送った時刻。キャンセル料は、初めの請求から決まった日数をあけて、同じ控えで試し直す */
const sentSinceMs = (row: { createdMs: number; attempts: number | null }) =>
  row.createdMs + (RETRY_DAYS[(row.attempts ?? 1) - 2] ?? 0) * DAY;
const answerOf = (intent: GatewayIntent): ChargeAnswer => ({
  intent,
  code: intent.failureCode,
});
/** 断られたことだけを返事にする。結果が分からない失敗は、例外のまま */
const refusalOf = (error: unknown): ChargeAnswer => {
  if (!(error instanceof GatewayRejectedError)) throw error;
  return { intent: null, code: error.reason };
};
/** キャンセル料を請求できる最後の時刻 */
export const claimEndMs = (money: ReservationMoney) =>
  money.reservation.startMs + FEE_CLAIM_MS;
const isDifferent = (a: PaymentRecord, b: PaymentRecord) =>
  a.status !== b.status ||
  a.capturedMinor !== b.capturedMinor ||
  a.refundedMinor !== b.refundedMinor;
