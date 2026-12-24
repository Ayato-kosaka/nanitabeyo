import { Injectable } from '@nestjs/common';
import { env } from '../../../../core/config/env';
import { BusinessTransaction, unavailable } from '../../../../core/business';
import { FakeGateway } from './fake.gateway';
import type { GatewayProvider, PaymentGateway } from './payment-gateway';
import { StripeGateway } from './stripe.gateway';

export type PaymentsMode = 'off' | 'fake' | 'stripe';
type Settings = Pick<
  typeof env,
  'API_NODE_ENV' | 'PAYMENTS_PROVIDER' | 'STRIPE_SECRET_KEY'
>;

/**
 * どの相手を使うか。取り違えは «起動しない» で止める。
 * 本番でお試しのまま動くと、客は «カードを登録した» つもりで、店には何も残らない。
 */
export function paymentsMode(settings: Settings = env): PaymentsMode {
  const isProduction = settings.API_NODE_ENV === 'production';
  const mode = settings.PAYMENTS_PROVIDER ?? (isProduction ? 'off' : 'fake');
  if (isProduction && mode === 'fake') {
    throw new Error('PAYMENTS_FAKE_IN_PRODUCTION');
  }
  if (mode === 'stripe') {
    const key = settings.STRIPE_SECRET_KEY ?? '';
    if (!/^(sk|rk)_(live|test)_/.test(key)) {
      throw new Error('STRIPE_SECRET_KEY_MISSING');
    }
    if (/^(sk|rk)_live_/.test(key) !== isProduction) {
      throw new Error('STRIPE_KEY_MODE_MISMATCH');
    }
  }
  return mode;
}

/** #2197 決済の相手を選ぶ、ただ 1 か所 */
@Injectable()
export class PaymentGateways {
  readonly mode = paymentsMode();
  readonly fake: FakeGateway;
  private readonly live: PaymentGateway | null;

  constructor(transaction: BusinessTransaction) {
    this.fake = new FakeGateway(transaction);
    this.live =
      this.mode === 'stripe'
        ? new StripeGateway(
            env.STRIPE_SECRET_KEY!,
            env.STRIPE_PUBLISHABLE_KEY ?? null,
          )
        : null;
  }

  /** 練習用の店は、どの環境でも必ずお試し。本物のお金を動かさない */
  forStore(store: { isDemo: boolean }): PaymentGateway | null {
    if (store.isDemo || this.mode === 'fake') return this.fake;
    return this.live;
  }

  /** 会社の受取口座。使っていない環境では 503 */
  forOrganization(): PaymentGateway {
    const gateway = this.forStore({ isDemo: false });
    if (!gateway) throw unavailable('NOT_CONFIGURED', 'payments are off');
    return gateway;
  }

  /** もう始まっている支払いは、始めたときの相手で最後まで進める */
  of(provider: GatewayProvider): PaymentGateway {
    if (provider === 'mock') return this.fake;
    if (!this.live) throw unavailable('NOT_CONFIGURED', 'payments are off');
    return this.live;
  }
}
