/**
 * #2197 決済会社との境目。ここより内側は、どの会社を使っているかを知らない。
 *
 * 【設計】
 * - 返すのは «いまの姿»。何が起きたか（通知の中身）ではなく、毎回この姿から台帳を合わせる。
 *   通知が二重に届いても、順番が入れ替わっても、同じ結果になる。
 * - お金が動く呼び出しには必ず idempotencyKey を渡す。同じ鍵の 2 回目は 1 回目の結果が返る。
 *   決済会社は鍵を 1 日ほどで忘れるので、鍵だけには頼らない。お金が動く呼び出しは、番号（支払い・返金の行）を
 *   書き留めた後にだけ送り、結果が分からなければ、もう一度送る前に retrieve で確かめる。
 */
import type { TestCard } from '@shared/contracts/payments';

export type GatewayProvider = 'stripe' | 'mock';
export type IntentKind = 'setup' | 'payment';
/** setup はカードの登録、payment は支払い（与信 → 確定） */
export type IntentState =
  | 'requires_card'
  | 'requires_action'
  | 'processing'
  | 'card_saved'
  | 'authorized'
  | 'succeeded'
  | 'cancelled';

export type GatewayRefund = {
  id: string;
  /** こちらの返金の行。店が決済会社の画面で直接返したものは null */
  refundId: string | null;
  amountMinor: number;
  status: 'pending' | 'succeeded' | 'failed';
};
export type GatewayIntent = {
  kind: IntentKind;
  id: string;
  /** 作ったときに付けたこちらの番号。違えば、ほかの支払いのもの */
  paymentId: string | null;
  state: IntentState;
  amountMinor: number;
  capturedMinor: number;
  refundedMinor: number;
  /** 決済手数料。まだ決まっていなければ null */
  feeMinor: number | null;
  /** 記録・保存・外部への送信をしない。客の画面へ 1 回渡すだけ */
  clientSecret: string | null;
  customerId: string | null;
  paymentMethodId: string | null;
  card: { brand: string; last4: string } | null;
  /** この時刻を過ぎると、押さえた枠が消える */
  captureBeforeMs: number | null;
  failureCode: string | null;
  refunds: readonly GatewayRefund[];
};
export type IntentRef = { accountId: string; kind: IntentKind; id: string };
/** 決済会社に渡す目印。客の氏名・連絡先は入れない */
export type PaymentTags = {
  paymentId: string;
  reservationId: string;
  storeId: string;
};
type NewIntent = {
  accountId: string;
  tags: PaymentTags;
  idempotencyKey: string;
};

export type AccountSnapshot = {
  id: string;
  isLive: boolean;
  state: 'pending' | 'in_review' | 'active' | 'restricted' | 'disconnected';
  canCharge: boolean;
  canPayout: boolean;
  /** 決済会社の項目の名前のまま（`identity.individual.documents` など） */
  requirements: readonly string[];
  dueMs: number | null;
};
export type GatewayDispute = {
  id: string;
  amountMinor: number;
  status: string;
  reason: string | null;
  evidenceDueMs: number | null;
};

export type WebhookEndpoint = 'platform' | 'connect' | 'accounts';
/** 通知から読むのは «どれを取り直すか» だけ */
export type ProviderEvent = {
  id: string;
  type: string;
  accountId: string | null;
  isLive: boolean;
  about:
    | { kind: IntentKind; id: string }
    | { kind: 'dispute'; id: string; intentId: string }
    | { kind: 'account'; id: string }
    | { kind: 'card'; id: string }
    /** 当社の口座の請求書（店舗 → 当社の利用料） */
    | { kind: 'invoice'; id: string }
    | { kind: 'other' };
};

export interface PaymentGateway {
  readonly provider: GatewayProvider;
  readonly isLive: boolean;
  /** 客の画面が入力欄を開くための公開の鍵。お試しでは null */
  readonly publishableKey: string | null;

  /** カードを預かる。いまは請求しない */
  createSetup(input: NewIntent): Promise<GatewayIntent>;
  /** 客が画面で払う。isManualCapture なら枠だけを押さえ、席が決まってから capture する */
  createPayment(
    input: NewIntent & {
      amountMinor: number;
      currency: string;
      isManualCapture: boolean;
    },
  ): Promise<GatewayIntent>;
  /** 預かったカードへの請求を作る。ここではお金は動かない。番号を書き留めてから chargeSaved を呼ぶ */
  createCharge(
    input: NewIntent & {
      amountMinor: number;
      currency: string;
      customerId: string;
    },
  ): Promise<GatewayIntent>;
  /**
   * 作ってある請求を、預かったカードへ、客のいない所で送る。カードに断られても例外にせず、いまの姿を返す。
   * 断られた後に試し直すときも、同じ支払いのまま呼ぶ（1 つの支払いは 1 回しか成立しない）
   */
  chargeSaved(
    input: IntentRef & { paymentMethodId: string; idempotencyKey: string },
  ): Promise<GatewayIntent>;
  retrieve(ref: IntentRef): Promise<GatewayIntent>;
  /**
   * 作ってある支払いを客に払ってもらう前に、本人認証を指定する（createCharge で作った支払いには付いていない）。
   * もう入力を受け付けない支払いなら、いまの姿を返す
   */
  requireAuthentication(ref: IntentRef): Promise<GatewayIntent>;
  /** amountMinor が押さえた額より少なければ、残りは放す */
  capture(
    ref: IntentRef & { amountMinor: number; idempotencyKey: string },
  ): Promise<GatewayIntent>;
  /** もう終わっていれば、いまの姿を返す */
  cancel(ref: IntentRef): Promise<GatewayIntent>;
  refund(
    ref: IntentRef & {
      refundId: string;
      amountMinor: number;
      idempotencyKey: string;
    },
  ): Promise<GatewayIntent>;
  /** 預かったカードを外す。もう外れていれば何もしない */
  detachCard(input: {
    accountId: string;
    paymentMethodId: string;
  }): Promise<void>;
  retrieveDispute(accountId: string, id: string): Promise<GatewayDispute>;

  createAccount(input: {
    organizationId: string;
    displayName: string;
    contactEmail: string;
    idempotencyKey: string;
  }): Promise<AccountSnapshot>;
  retrieveAccount(id: string): Promise<AccountSnapshot>;
  createOnboardingLink(input: {
    accountId: string;
    returnUrl: string;
    refreshUrl: string;
  }): Promise<{ url: string; expiresMs: number }>;
  setPayoutSchedule(
    accountId: string,
    schedule: 'manual' | 'weekly' | 'monthly',
  ): Promise<void>;
}

/** お試しの相手だけが持つ、客・審査・店の画面の代わり */
export interface MockControls {
  enterCard(
    ref: IntentRef,
    card: TestCard,
    isAuthenticationRefused: boolean,
  ): Promise<GatewayIntent>;
  setAccountState(
    id: string,
    state: AccountSnapshot['state'],
  ): Promise<AccountSnapshot>;
  /** 店の残高が足りない口座。返金は «手続き中» で止まる */
  setBalanceShort(accountId: string, isShort: boolean): Promise<void>;
  /** 当社から口座が見えない間。どの呼び出しも GatewayAccountHiddenError になる */
  setHidden(accountId: string, isHidden: boolean): Promise<void>;
  /** 手続き中の返金の結末 */
  finishRefunds(
    ref: IntentRef,
    status: 'succeeded' | 'failed',
  ): Promise<GatewayIntent>;
}

/** 相手につながらない・混んでいる・当社の認証の誤り。同じ鍵でもう一度呼べばよい */
export class GatewayUnavailableError extends Error {
  constructor(readonly reason: string) {
    super(`PAYMENT_GATEWAY_UNAVAILABLE:${reason}`);
  }
}
/**
 * 口座が当社から見えない（接続が切れている・権限が無い）。前に頼んだことが実行されたかどうかも分からないので、
 * «断られた» とは扱わない。見えるようになるまで待つ
 */
export class GatewayAccountHiddenError extends GatewayUnavailableError {}
/**
 * 決済会社が «実行しない» と答えた（設定の誤り・もう終わっている支払い）。もう一度呼んでも通らない。
 * 結果が分からないだけのものを、これにしない。reason は決済会社の code だけで、文は入れない
 */
export class GatewayRejectedError extends Error {
  constructor(readonly reason: string) {
    super(`PAYMENT_GATEWAY_REJECTED:${reason}`);
  }
}
/** 通知の署名が合わない・古すぎる */
export class WebhookSignatureError extends Error {}

// ---- 断られた理由 ----

/** 時間をおけば通ることがある断り。日をあけて試し直す */
const RETRYABLE = new Set([
  'insufficient_funds',
  'card_velocity_exceeded',
  'withdrawal_count_limit_exceeded',
  'processing_error',
  'try_again_later',
  'issuer_not_available',
  'reenter_transaction',
  'approve_with_id',
]);
export type FailureClass = 'retry_later' | 'needs_guest';
/** 本人確認が要る・カードが使えない・不明 は、客に自分で払ってもらう。使えないカードを何度も試すと店の口座の評価が下がる */
export const classifyFailure = (code: string | null): FailureClass =>
  code !== null && RETRYABLE.has(code) ? 'retry_later' : 'needs_guest';
