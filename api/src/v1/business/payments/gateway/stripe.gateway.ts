import Stripe = require('stripe');
import {
  type AccountSnapshot,
  GatewayAccountHiddenError,
  type GatewayDispute,
  type GatewayIntent,
  GatewayRejectedError,
  GatewayUnavailableError,
  type IntentState,
  type PaymentGateway,
  type PaymentTags,
} from './payment-gateway';

/** 店の口座の画面に «なに食べよ» の処理だと分かる名前で残す */
const APP_INFO = { name: 'nanitabeyo' };
const CARD_ONLY = ['card' as const];
const EXPAND_PAYMENT = [
  'payment_method',
  'latest_charge.balance_transaction',
  'latest_charge.refunds',
];

/** 試験で、相手の代わりの手元のサーバーへ向ける */
export type StripeServer = { host?: string; port?: number; protocol?: 'http' };
export const stripeClient = (secretKey: string, server: StripeServer = {}) =>
  new Stripe(secretKey, {
    appInfo: APP_INFO,
    maxNetworkRetries: 2,
    timeout: 20_000,
    telemetry: false,
    ...server,
  });

/**
 * #2197 Stripe。客の支払いは **店の口座に直接** 立てる（`stripeAccount`）。当社の口座は通らない。
 *
 * 【設計】
 * - 自動の再試行は SDK に任せる（つながらない・500 のときだけ。idempotencyKey があるので二重にならない）。
 * - カードが断られたときは例外になる。断られた支払いを取り直し、«いまの姿» として返す。
 *   例外の文は客の情報を含みうるので、記録するのは code だけ。
 */
export class StripeGateway implements PaymentGateway {
  readonly provider = 'stripe';
  readonly isLive: boolean;
  private readonly stripe: InstanceType<typeof Stripe>;

  constructor(
    secretKey: string,
    readonly publishableKey: string | null,
    server?: StripeServer,
  ) {
    this.isLive = /^(sk|rk)_live_/.test(secretKey);
    this.stripe = stripeClient(secretKey, server);
  }

  createSetup: PaymentGateway['createSetup'] = (input) =>
    guard(async () => {
      const { accountId, tags, idempotencyKey } = input;
      const customer = await this.stripe.customers.create(
        { metadata: metadataOf(tags) },
        on(accountId, `${idempotencyKey}:customer`),
      );
      const intent = await this.stripe.setupIntents.create(
        {
          customer: customer.id,
          usage: 'off_session',
          allowed_payment_method_types: CARD_ONLY,
          payment_method_options: { card: { request_three_d_secure: 'any' } },
          metadata: metadataOf(tags),
          expand: ['payment_method'],
        },
        on(accountId, idempotencyKey),
      );
      return readSetup(intent);
    });

  createPayment: PaymentGateway['createPayment'] = (input) =>
    guard(async () => {
      const intent = await this.stripe.paymentIntents.create(
        {
          amount: input.amountMinor,
          currency: input.currency.toLowerCase(),
          capture_method: input.isManualCapture ? 'manual' : 'automatic',
          allowed_payment_method_types: CARD_ONLY,
          payment_method_options: { card: { request_three_d_secure: 'any' } },
          metadata: metadataOf(input.tags),
          expand: EXPAND_PAYMENT,
        },
        on(input.accountId, input.idempotencyKey),
      );
      return readPayment(intent);
    });

  createCharge: PaymentGateway['createCharge'] = (input) =>
    guard(async () => {
      const intent = await this.stripe.paymentIntents.create(
        {
          amount: input.amountMinor,
          currency: input.currency.toLowerCase(),
          customer: input.customerId,
          allowed_payment_method_types: CARD_ONLY,
          metadata: { ...metadataOf(input.tags), purpose: 'cancellation_fee' },
          expand: EXPAND_PAYMENT,
        },
        on(input.accountId, input.idempotencyKey),
      );
      return readPayment(intent);
    });

  chargeSaved: PaymentGateway['chargeSaved'] = (input) =>
    guard(async () => {
      try {
        const intent = await this.stripe.paymentIntents.confirm(
          input.id,
          {
            payment_method: input.paymentMethodId,
            off_session: true,
            expand: EXPAND_PAYMENT,
          },
          on(input.accountId, input.idempotencyKey),
        );
        return readPayment(intent);
      } catch (error) {
        // カードが断られた。断られた理由は、支払いの «いまの姿» に付いている
        if (!(error instanceof Stripe.errors.StripeCardError)) throw error;
        return this.retrieve(input);
      }
    });

  retrieve: PaymentGateway['retrieve'] = (ref) =>
    guard(async () =>
      ref.kind === 'setup'
        ? readSetup(
            await this.stripe.setupIntents.retrieve(
              ref.id,
              { expand: ['payment_method'] },
              on(ref.accountId),
            ),
          )
        : readPayment(
            await this.stripe.paymentIntents.retrieve(
              ref.id,
              { expand: EXPAND_PAYMENT },
              on(ref.accountId),
            ),
          ),
    );

  requireAuthentication: PaymentGateway['requireAuthentication'] = (ref) =>
    guard(async () => {
      try {
        const intent = await this.stripe.paymentIntents.update(
          ref.id,
          {
            payment_method_options: { card: { request_three_d_secure: 'any' } },
            expand: EXPAND_PAYMENT,
          },
          on(ref.accountId),
        );
        return readPayment(intent);
      } catch (error) {
        // 先に終わっていた（ほかの画面で払われた・取り消した）
        if (codeOf(error)?.endsWith('_unexpected_state') !== true) throw error;
        return this.retrieve(ref);
      }
    });

  capture: PaymentGateway['capture'] = (input) =>
    guard(async () => {
      await this.stripe.paymentIntents.capture(
        input.id,
        { amount_to_capture: input.amountMinor },
        on(input.accountId, input.idempotencyKey),
      );
      // 手数料は確定の少しあとに決まる。取り直して、決まっていれば一緒に読む
      return this.retrieve(input);
    });

  cancel: PaymentGateway['cancel'] = (ref) =>
    guard(async () => {
      try {
        if (ref.kind === 'setup') {
          await this.stripe.setupIntents.cancel(ref.id, {}, on(ref.accountId));
        } else {
          await this.stripe.paymentIntents.cancel(
            ref.id,
            {},
            on(ref.accountId),
          );
        }
      } catch (error) {
        // 先に終わっていた（通ってしまった・もう取り消した）。いまの姿を見て決めてもらう
        if (codeOf(error)?.endsWith('_unexpected_state') !== true) throw error;
      }
      return this.retrieve(ref);
    });

  refund: PaymentGateway['refund'] = (input) =>
    guard(async () => {
      await this.stripe.refunds.create(
        {
          payment_intent: input.id,
          amount: input.amountMinor,
          metadata: { refund_id: input.refundId },
        },
        on(input.accountId, input.idempotencyKey),
      );
      return this.retrieve(input);
    });

  detachCard: PaymentGateway['detachCard'] = async (input) => {
    try {
      await guard(() =>
        this.stripe.paymentMethods.detach(
          input.paymentMethodId,
          {},
          on(input.accountId),
        ),
      );
    } catch (error) {
      // もう外れている
      if (
        !(error instanceof GatewayRejectedError) ||
        !['resource_missing', 'payment_method_not_attached'].includes(
          error.reason,
        )
      ) {
        throw error;
      }
    }
  };

  retrieveDispute: PaymentGateway['retrieveDispute'] = (accountId, id) =>
    guard(async (): Promise<GatewayDispute> => {
      const dispute = await this.stripe.disputes.retrieve(
        id,
        {},
        on(accountId),
      );
      const dueBy = dispute.evidence_details?.due_by ?? null;
      return {
        id: dispute.id,
        amountMinor: dispute.amount,
        status: dispute.status,
        reason: dispute.reason,
        evidenceDueMs: dueBy === null ? null : dueBy * 1000,
      };
    });

  createAccount: PaymentGateway['createAccount'] = (input) =>
    guard(async () => {
      const account = await this.stripe.v2.core.accounts.create(
        {
          contact_email: input.contactEmail,
          display_name: input.displayName,
          dashboard: 'full',
          identity: { country: 'jp' },
          configuration: {
            merchant: { capabilities: { card_payments: { requested: true } } },
          },
          defaults: {
            responsibilities: {
              fees_collector: 'stripe',
              losses_collector: 'stripe',
            },
          },
          metadata: { organization_id: input.organizationId },
          include: ['configuration.merchant', 'requirements'],
        },
        { idempotencyKey: input.idempotencyKey },
      );
      return readAccount(account);
    });

  retrieveAccount: PaymentGateway['retrieveAccount'] = (id) =>
    guard(async () => {
      try {
        return readAccount(
          await this.stripe.v2.core.accounts.retrieve(id, {
            include: ['configuration.merchant', 'requirements'],
          }),
        );
      } catch (error) {
        // 店が接続を切ると、当社からは見えなくなる
        if (!isGone(error)) throw error;
        return {
          id,
          isLive: this.isLive,
          state: 'disconnected',
          canCharge: false,
          canPayout: false,
          requirements: [],
          dueMs: null,
        };
      }
    });

  createOnboardingLink: PaymentGateway['createOnboardingLink'] = (input) =>
    guard(async () => {
      const link = await this.stripe.v2.core.accountLinks.create({
        account: input.accountId,
        use_case: {
          type: 'account_onboarding',
          account_onboarding: {
            return_url: input.returnUrl,
            refresh_url: input.refreshUrl,
          },
        },
      });
      return { url: link.url, expiresMs: Date.parse(link.expires_at) };
    });

  setPayoutSchedule: PaymentGateway['setPayoutSchedule'] = (
    accountId,
    schedule,
  ) =>
    guard(async () => {
      await this.stripe.balanceSettings.update(
        {
          payments: {
            payouts: {
              schedule: {
                interval: schedule,
                ...(schedule === 'weekly'
                  ? { weekly_payout_days: ['friday'] }
                  : {}),
                ...(schedule === 'monthly'
                  ? { monthly_payout_days: [31] }
                  : {}),
              },
            },
          },
        },
        on(accountId),
      );
    });
}

const on = (accountId: string, idempotencyKey?: string) => ({
  stripeAccount: accountId,
  ...(idempotencyKey ? { idempotencyKey } : {}),
});
const metadataOf = (tags: PaymentTags) => ({
  payment_id: tags.paymentId,
  reservation_id: tags.reservationId,
  store_id: tags.storeId,
});

const codeOf = (error: unknown): string | null =>
  (error as { code?: string }).code ?? null;
const isGone = (error: unknown) =>
  error instanceof Stripe.errors.StripePermissionError ||
  ['account_invalid', 'resource_missing', 'not_found'].includes(
    codeOf(error) ?? '',
  );

/** 当社の鍵では、その口座に触れない。頼んだことが前に実行されていても、同じ答えになる */
const isHidden = (error: InstanceType<typeof Stripe.errors.StripeError>) =>
  error.statusCode === 403 || error.code === 'account_invalid';

/**
 * 実行されたかどうかが分からない・時間をおけば通る失敗。401 は当社の鍵の誤りで、口座の接続は切れていない。
 * 鍵を直した後に続きをする。424 は決済会社の先の相手の失敗
 */
const TEMPORARY_STATUS = [0, 401, 409, 424, 429];
const TEMPORARY_CODE = ['lock_timeout', 'rate_limit'];

/** 例外を «結果が分からない»（届かない・口座が見えない）と «実行しないと断られた» に分ける。文は捨てる */
export async function guard<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof Stripe.errors.StripeError)) throw error;
    const code = codeOf(error) ?? error.type;
    if (isHidden(error)) throw new GatewayAccountHiddenError(code);
    const status = error.statusCode ?? 0;
    const isTemporary =
      error instanceof Stripe.errors.StripeConnectionError ||
      TEMPORARY_STATUS.includes(status) ||
      status >= 500 ||
      TEMPORARY_CODE.includes(code);
    throw isTemporary
      ? new GatewayUnavailableError(code)
      : new GatewayRejectedError(code);
  }
}

export const cardOf = (method: unknown): GatewayIntent['card'] => {
  const card = (method as Stripe.PaymentMethod | null)?.card;
  return card?.last4 ? { brand: card.brand, last4: card.last4 } : null;
};
export const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === 'string' ? value : (value?.id ?? null);

const SETUP_STATE: Readonly<Record<string, IntentState>> = {
  requires_payment_method: 'requires_card',
  requires_confirmation: 'requires_card',
  requires_action: 'requires_action',
  processing: 'processing',
  succeeded: 'card_saved',
  canceled: 'cancelled',
};
const PAYMENT_STATE: Readonly<Record<string, IntentState>> = {
  ...SETUP_STATE,
  requires_capture: 'authorized',
  succeeded: 'succeeded',
};

function readSetup(intent: Stripe.SetupIntent): GatewayIntent {
  return {
    kind: 'setup',
    id: intent.id,
    paymentId: intent.metadata?.payment_id ?? null,
    state: SETUP_STATE[intent.status] ?? 'processing',
    amountMinor: 0,
    capturedMinor: 0,
    refundedMinor: 0,
    feeMinor: null,
    clientSecret: intent.client_secret,
    customerId: idOf(intent.customer),
    paymentMethodId: idOf(intent.payment_method),
    card: cardOf(intent.payment_method),
    captureBeforeMs: null,
    failureCode:
      intent.last_setup_error?.decline_code ??
      intent.last_setup_error?.code ??
      null,
    refunds: [],
  };
}

const isRefundFailed = ({ status }: Stripe.Refund) =>
  status === 'failed' || status === 'canceled';

/** 客に戻った（戻りつつある）額。断られた返金は数えない。全件が手元に無いときは、決済会社の合計を使う */
function refundedOf(charge: Stripe.Charge | null): number {
  const refunds = charge?.refunds;
  if (!refunds || refunds.has_more) return charge?.amount_refunded ?? 0;
  return refunds.data
    .filter((refund) => !isRefundFailed(refund))
    .reduce((sum, refund) => sum + refund.amount, 0);
}

function readPayment(intent: Stripe.PaymentIntent): GatewayIntent {
  const charge =
    typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
  const card = charge?.payment_method_details?.card;
  const balance = charge?.balance_transaction;
  const error = intent.last_payment_error;
  return {
    kind: 'payment',
    id: intent.id,
    paymentId: intent.metadata?.payment_id ?? null,
    state: PAYMENT_STATE[intent.status] ?? 'processing',
    amountMinor: intent.amount,
    capturedMinor: intent.amount_received,
    refundedMinor: refundedOf(charge),
    feeMinor: typeof balance === 'object' ? (balance?.fee ?? null) : null,
    clientSecret: intent.client_secret,
    customerId: idOf(intent.customer),
    paymentMethodId: idOf(intent.payment_method),
    card:
      cardOf(intent.payment_method) ??
      (card?.last4
        ? { brand: card.brand ?? 'unknown', last4: card.last4 }
        : null),
    captureBeforeMs: card?.capture_before ? card.capture_before * 1000 : null,
    failureCode: error
      ? error.code === 'authentication_required'
        ? error.code
        : (error.decline_code ?? error.code ?? 'unknown')
      : null,
    refunds: (charge?.refunds?.data ?? []).map((refund) => ({
      id: refund.id,
      refundId: refund.metadata?.refund_id ?? null,
      amountMinor: refund.amount,
      status:
        refund.status === 'succeeded'
          ? 'succeeded'
          : isRefundFailed(refund)
            ? 'failed'
            : 'pending',
    })),
  };
}

function readAccount(account: Stripe.V2.Core.Account): AccountSnapshot {
  const { capabilities } = account.configuration?.merchant ?? {};
  const cards = capabilities?.card_payments?.status;
  const payouts = capabilities?.stripe_balance?.payouts?.status;
  const entries = account.requirements?.entries ?? [];
  const waitingForStore = entries.filter(
    (entry) => entry.awaiting_action_from === 'user',
  );
  const due = account.requirements?.summary?.minimum_deadline?.time;
  const canCharge = cards === 'active';
  return {
    id: account.id,
    isLive: account.livemode,
    // 開いたばかりの口座も «制限» で返ってくる。足りない項目が残っている間は «あと少し» として扱い、
    // 前に使えていた口座が止まったのかどうかは、覚えている側（PaymentAccounts）が見分ける
    state: canCharge
      ? 'active'
      : waitingForStore.length > 0
        ? 'pending'
        : cards === 'pending' || cards === undefined
          ? 'in_review'
          : 'restricted',
    canCharge,
    canPayout: payouts === 'active',
    requirements: waitingForStore.map((entry) => entry.description),
    dueMs: due ? Date.parse(due) : null,
  };
}
