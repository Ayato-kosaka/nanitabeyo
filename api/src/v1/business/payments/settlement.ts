/**
 * #2197 予約とお金の «あるべき姿» を決める、ただ 1 つの表。
 *
 * 【設計】
 * - «何が起きたか» ではなく «いまどうなっているか» だけを見て、次にすることを 1 つ返す。
 *   だから、通知が二重でも順番が違っても、途中で落ちてもう一度呼ばれても、同じ所へ行き着く。
 * - ここは計算だけ。決済会社も DB も呼ばない（呼ぶのは settlement.service.ts）。
 * - 決済の側から予約を動かすのは «認証が通った → 受ける» だけ。返金や不審請求で予約の状態を変えない。
 */
import {
  type CancellationTerms,
  type FeeQuote,
  quoteFee,
  type VisitTime,
} from '@shared/domain/cancellationFee';
import type { GuestSettlement } from '@shared/contracts/guestBooking';
import type {
  CancelledBy,
  ReservationPaymentStatus,
} from '@shared/domain/ledger/types';
import { FEE_CLAIM_DAYS } from '@shared/domain/paymentPolicy';
import type { ReservationStatus } from '@shared/domain/reservationStatus';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 決済会社が受ける、円の最も小さい請求 */
export const MIN_CHARGE_MINOR = 50;
/** 帰ってからこの時間がたったら、預かったカードを外す（会計の直しで使うことがあるため、すぐには外さない） */
export const RELEASE_AFTER_LEAVE_MS = DAY;
/** «来なかった» を押し間違いと分かって戻す時間。過ぎたら、前払いの差額を返す */
export const NO_SHOW_REFUND_AFTER_MS = DAY;
/** 押さえの期限が切れた直後に認証が通ったとき、席を取り直してよい時間 */
export const REVIVE_WITHIN_MS = 30 * MINUTE;
export const FEE_CLAIM_MS = FEE_CLAIM_DAYS * DAY;

export type PaymentRowStatus =
  | 'pending'
  | 'requires_action'
  | 'processing'
  | 'card_saved'
  | 'authorized'
  | 'succeeded'
  | 'released'
  | 'failed'
  | 'cancelled';

/** 客か店の次の操作を待っている支払い。終わらせるまで、払える・送り直せる */
export const OPEN_STATUSES: readonly string[] = [
  'pending',
  'requires_action',
] satisfies PaymentRowStatus[];

export type ReservationFacts = {
  status: ReservationStatus;
  paymentStatus: ReservationPaymentStatus;
  startMs: number;
  partySize: number;
  confirmedMs: number | null;
  leftMs: number | null;
  cancelledMs: number | null;
  cancelledBy: CancelledBy | null;
  cancelReason: string | null;
};
export type MainFacts = {
  status: PaymentRowStatus;
  amountMinor: number;
  capturedMinor: number;
  refundedMinor: number;
  /** カードの登録し直しの期限。仮押さえの間は、台帳の側が期限を見る */
  linkExpiresMs: number | null;
};
export type FeeFacts = {
  status: PaymentRowStatus;
  amountMinor: number;
  capturedMinor: number;
  refundedMinor: number;
  isWaived: boolean;
  /** 予約が戻った・請求額が無くなったので、こちらがやめた */
  isSuperseded: boolean;
  linkExpiresMs: number | null;
  /** 次に試す時刻。返事を待つ間は、送り直す時刻。null は試す予定なし */
  nextAttemptMs: number | null;
};
export type SettlementFacts = {
  nowMs: number;
  reservation: ReservationFacts;
  visit: VisitTime;
  needsApproval: boolean;
  terms: CancellationTerms | null;
  main: MainFacts | null;
  fee: FeeFacts | null;
  /** 来なかったとき、自動で請求するまでの時間。null は人が押すまで */
  autoChargeAfterHours: number | null;
};

export type SettlementStep =
  /** 席を受ける（返事をする店では «返事待ち» へ） */
  | { do: 'accept'; action: 'confirm' | 'submit' }
  /** 期限切れで消えた予約の席を取り直す。取れなければ放す */
  | { do: 'revive' }
  | { do: 'capture'; amountMinor: number }
  /** 入力の途中の支払い・押さえた枠をやめる */
  | { do: 'cancel_main' }
  /** 預かったカードを外す */
  | { do: 'release_card' }
  /** 受け取った額のうち、この額だけを残して返す */
  | { do: 'refund_to'; keepMinor: number; reason: 'guest' | 'store' }
  /** 戻した予約の客に、もう一度カードを登録してもらう */
  | { do: 'reopen' }
  | { do: 'charge_fee'; amountMinor: number }
  | { do: 'retry_fee' }
  /** 予約が戻った・請求額が無くなった・期限が切れたので、請求をやめる */
  | { do: 'cancel_fee'; isFinal: boolean };
export type SettlementPlan = {
  paymentStatus: ReservationPaymentStatus;
  step: SettlementStep | null;
};

/** 決まりどおりのキャンセル料。請求の画面・自動の請求・返金の計算が、すべてこれを読む */
export function dueFee(
  facts: Pick<SettlementFacts, 'reservation' | 'visit' | 'terms'>,
): FeeQuote | null {
  const { reservation: r, visit, terms } = facts;
  if (!terms) return null;
  const common = {
    terms,
    visit,
    partySize: r.partySize,
    minChargeMinor: MIN_CHARGE_MINOR,
  };
  if (r.status === 'no_show') {
    return quoteFee({ ...common, atMs: r.startMs, cause: { kind: 'no_show' } });
  }
  // 店が受ける前に取りやめた予約では、契約が成り立っていない
  if (r.status !== 'cancelled' || r.confirmedMs === null) return null;
  return quoteFee({
    ...common,
    atMs: r.cancelledMs ?? r.startMs,
    cause: { kind: 'cancelled', by: r.cancelledBy ?? 'store' },
  });
}

/** いまの決まりで、まだ返していない額 */
export type RefundDue = {
  /** «いくらから-いくらまで» 返すか。返した額か決まりが変わると、鍵も変わる */
  key: string;
  amountMinor: number;
  by: 'guest' | 'store';
};
export function refundDue(facts: SettlementFacts): RefundDue | null {
  const { step } = planSettlement(facts);
  const { main } = facts;
  if (step?.do !== 'refund_to' || !main) return null;
  const targetMinor = main.capturedMinor - step.keepMinor;
  return {
    key: `${main.refundedMinor}-${targetMinor}`,
    amountMinor: targetMinor - main.refundedMinor,
    by: step.reason,
  };
}

/** 客の手続きが済み、カードか代金を預かったことがある */
export const hadMoney = (main: Pick<MainFacts, 'status'>) =>
  !['pending', 'requires_action', 'failed', 'cancelled'].includes(main.status);

/**
 * 取消・無断キャンセルのあとに、客へ示す金額。
 * 請求の予定（`dueFee`）より、実際に受け取った額・返した額を優先する。店が減額・免除・返金しても、実際の額と一致する。
 */
export function guestSettlement(
  facts: SettlementFacts,
): GuestSettlement | null {
  const { reservation, main, fee, terms } = facts;
  const isOver =
    reservation.status === 'cancelled' || reservation.status === 'no_show';
  if (!isOver || !main || !hadMoney(main)) return null;
  const answer = (
    state: GuestSettlement['fee'],
    feeMinor: number,
    refundMinor = 0,
  ): GuestSettlement => ({
    fee: feeMinor > 0 ? state : 'none',
    feeMinor,
    refundMinor,
    currency: terms?.currency ?? 'JPY',
  });
  const dueMinor = dueFee(facts)?.feeMinor ?? 0;
  if (main.status === 'succeeded') {
    const keptMinor = Math.min(
      dueMinor,
      main.capturedMinor - main.refundedMinor,
    );
    return answer('paid', keptMinor, main.capturedMinor - keptMinor);
  }
  if (fee?.status === 'succeeded') {
    return answer('paid', fee.capturedMinor - fee.refundedMinor);
  }
  // カードを外した・免除したあとは、もう請求しない
  if (main.status === 'released' || fee?.isWaived) return answer('none', 0);
  // 店が減額して請求していれば、その額
  const isCharging = fee !== null && fee.status !== 'cancelled';
  return answer('due', isCharging ? fee.amountMinor : dueMinor);
}

export const LIVE: ReadonlySet<ReservationStatus> = new Set([
  'requested',
  'confirmed',
  'seated',
  'paid',
  'left',
]);

export function planSettlement(facts: SettlementFacts): SettlementPlan {
  const { reservation: r, main } = facts;
  const stay = (
    paymentStatus: ReservationPaymentStatus,
    step: SettlementStep | null = null,
  ): SettlementPlan => ({ paymentStatus, step });
  if (!main) return stay(r.paymentStatus);

  switch (main.status) {
    case 'pending':
    case 'requires_action':
    case 'processing': {
      if (r.status === 'hold') return stay('pending');
      const isWaitingForGuest =
        (r.status === 'confirmed' || r.status === 'requested') &&
        (main.linkExpiresMs === null || main.linkExpiresMs > facts.nowMs);
      if (isWaitingForGuest || main.status === 'processing') {
        return stay('pending');
      }
      return stay(LIVE.has(r.status) ? 'none' : 'failed', {
        do: 'cancel_main',
      });
    }
    case 'failed':
    case 'cancelled':
      return stay(LIVE.has(r.status) ? 'none' : 'failed');
    case 'card_saved':
      return planCardSaved(facts, stay);
    case 'authorized':
      return planAuthorized(facts, main, stay);
    case 'succeeded':
      return planCaptured(facts, main, stay);
    case 'released': {
      const { fee } = facts;
      // 登録し直しの行を作ると、前の請求は見えなくなる。その前に終わらせる
      if (isFeeOpen(fee)) {
        return stay('fee_pending', { do: 'cancel_fee', isFinal: false });
      }
      const isBack =
        (r.status === 'confirmed' || r.status === 'requested') &&
        r.startMs > facts.nowMs;
      if (isBack) return stay('none', { do: 'reopen' });
      // 請求額が無くなった予約に、前の «請求できなかった» を出さない
      const isFailedInVain =
        fee?.status === 'failed' && !dueFee(facts)?.feeMinor;
      return stay((isFailedInVain ? null : feeStatus(fee)) ?? 'released');
    }
  }
}

type Stay = (
  status: ReservationPaymentStatus,
  step?: SettlementStep | null,
) => SettlementPlan;

/** 通ったカードで、予約を先へ進める。null なら、もう進んでいる */
function advance(facts: SettlementFacts): SettlementStep | null {
  const { reservation: r, nowMs } = facts;
  if (r.status === 'hold') {
    return { do: 'accept', action: facts.needsApproval ? 'submit' : 'confirm' };
  }
  const isJustExpired =
    // 返事をする店の席を、返事を待たずに取り直さない
    !facts.needsApproval &&
    r.status === 'cancelled' &&
    r.cancelReason === 'hold_expired' &&
    r.confirmedMs === null &&
    r.startMs > nowMs &&
    nowMs - (r.cancelledMs ?? 0) < REVIVE_WITHIN_MS;
  return isJustExpired ? { do: 'revive' } : null;
}

function planCardSaved(facts: SettlementFacts, stay: Stay): SettlementPlan {
  const { reservation: r, fee, nowMs } = facts;
  const step = advance(facts);
  if (step) return stay('card_saved', step);

  if (LIVE.has(r.status)) {
    // 来なかった・取り消した、が押し間違いだった
    if (isFeeOpen(fee)) {
      return stay('card_saved', { do: 'cancel_fee', isFinal: false });
    }
    const settled = feeStatus(fee);
    if (settled && fee?.status === 'succeeded') return stay(settled);
    const isDone =
      r.status === 'left' &&
      r.leftMs !== null &&
      nowMs >= r.leftMs + RELEASE_AFTER_LEAVE_MS;
    return isDone
      ? stay('released', { do: 'release_card' })
      : stay('card_saved');
  }

  if (
    fee?.status === 'succeeded' ||
    (fee?.status === 'cancelled' && fee.isWaived)
  ) {
    return stay(feeStatus(fee)!, { do: 'release_card' });
  }
  const due = dueFee(facts);
  if (!due || due.feeMinor === 0) {
    // カードを外すだけでは、客に送ったリンクから払えてしまう
    return isFeeOpen(fee)
      ? stay('fee_pending', { do: 'cancel_fee', isFinal: false })
      : stay('released', { do: 'release_card' });
  }
  if (fee?.status === 'processing') return stay('fee_pending');
  if (fee?.status === 'requires_action') {
    return fee.linkExpiresMs !== null && fee.linkExpiresMs <= nowMs
      ? stay('fee_failed', { do: 'cancel_fee', isFinal: true })
      : stay('fee_pending');
  }
  const isPastClaim = nowMs > r.startMs + FEE_CLAIM_MS;
  if (fee?.status === 'pending') {
    // 結果が分からないまま、同意の文に書いた日数を過ぎた。つながるようになっても、もうカードへは送らない
    if (isPastClaim) {
      return stay('fee_failed', { do: 'cancel_fee', isFinal: true });
    }
    // 予約が戻って請求をやめる途中で止まり、また «来なかった» になった。やめ切って、もう一度店に決めてもらう
    if (fee.nextAttemptMs === null) {
      return stay('fee_pending', { do: 'cancel_fee', isFinal: false });
    }
    const isTime = fee.nextAttemptMs <= nowMs;
    return stay('fee_pending', isTime ? { do: 'retry_fee' } : null);
  }
  // 同意の文に書いた日数を過ぎたら、もう請求しない。カードも外す
  if (isPastClaim) {
    return stay(fee?.status === 'failed' ? 'fee_failed' : 'released', {
      do: 'release_card',
    });
  }
  if (fee?.status === 'failed') return stay('fee_failed');
  const { autoChargeAfterHours } = facts;
  // 前の請求が、こちらの記録なしに決済会社の側で終わっている。店が免除している途中か、店が決済会社の画面で
  // 取り消したので、新しい請求を自動では始めない
  const isOpenToCharge = fee === null || fee.isSuperseded;
  const isAutomatic =
    isOpenToCharge &&
    r.status === 'no_show' &&
    autoChargeAfterHours !== null &&
    nowMs >= r.startMs + autoChargeAfterHours * HOUR;
  return stay(
    'fee_pending',
    isAutomatic ? { do: 'charge_fee', amountMinor: due.feeMinor } : null,
  );
}

function planAuthorized(
  facts: SettlementFacts,
  main: MainFacts,
  stay: Stay,
): SettlementPlan {
  const { reservation: r } = facts;
  const step = advance(facts);
  if (step) return stay('authorized', step);
  // 返事をする前は、押さえたまま持つ
  if (r.status === 'requested') return stay('authorized');
  if (LIVE.has(r.status)) {
    return stay('authorized', { do: 'capture', amountMinor: main.amountMinor });
  }
  const due = dueFee(facts)?.feeMinor ?? 0;
  return due > 0
    ? stay('authorized', {
        do: 'capture',
        amountMinor: Math.min(due, main.amountMinor),
      })
    : stay('released', { do: 'cancel_main' });
}

function planCaptured(
  facts: SettlementFacts,
  main: MainFacts,
  stay: Stay,
): SettlementPlan {
  const { reservation: r, nowMs } = facts;
  const heldMinor = main.capturedMinor - main.refundedMinor;
  const status: ReservationPaymentStatus =
    main.refundedMinor === 0
      ? 'captured'
      : heldMinor === 0
        ? 'refunded'
        : 'partially_refunded';
  const isBack =
    (r.status === 'confirmed' || r.status === 'requested') &&
    r.startMs > nowMs &&
    heldMinor === 0;
  if (isBack) return stay('none', { do: 'reopen' });
  if (heldMinor === 0 || LIVE.has(r.status)) return stay(status);
  // 誤登録の削除は台帳の側が止める。それでも消えていたら、受け取ったままにしない
  const isStoreSide =
    r.status === 'deleted' ||
    (r.status === 'cancelled' && r.cancelledBy !== 'guest');
  if (r.status === 'no_show' && nowMs < r.startMs + NO_SHOW_REFUND_AFTER_MS) {
    return stay(status);
  }
  const keepMinor = isStoreSide ? 0 : (dueFee(facts)?.feeMinor ?? 0);
  return keepMinor < heldMinor
    ? stay(status, {
        do: 'refund_to',
        keepMinor,
        reason: isStoreSide ? 'store' : 'guest',
      })
    : stay(status);
}

const isFeeOpen = (fee: FeeFacts | null) =>
  fee !== null && OPEN_STATUSES.includes(fee.status);

/** キャンセル料の行だけから言えること。まだ動いていなければ null */
function feeStatus(fee: FeeFacts | null): ReservationPaymentStatus | null {
  if (!fee) return null;
  switch (fee.status) {
    case 'succeeded':
      return fee.refundedMinor >= fee.capturedMinor ? 'refunded' : 'fee_paid';
    case 'failed':
      return 'fee_failed';
    case 'cancelled':
      return fee.isWaived ? 'waived' : null;
    case 'pending':
    case 'requires_action':
    case 'processing':
      return 'fee_pending';
    default:
      return null;
  }
}
