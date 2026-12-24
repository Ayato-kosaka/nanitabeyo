import { Injectable } from '@nestjs/common';
import { env } from '../../../../core/config/env';
import { BusinessTransaction, unavailable } from '../../../../core/business';
import {
  type PaymentsMode,
  paymentsMode,
} from '../../payments/gateway/payment-gateways';
import type { GatewayProvider } from '../../payments/gateway/payment-gateway';
import type { BillingGateway } from './billing-gateway';
import { FakeBillingGateway } from './fake-billing.gateway';
import { StripeBillingGateway } from './stripe-billing.gateway';

/** #2197 利用料の請求の相手を選ぶ、ただ 1 か所。どちらにするかは、予約の決済と同じ設定で決まる */
@Injectable()
export class BillingGateways {
  readonly mode: PaymentsMode = paymentsMode();
  readonly fake: FakeBillingGateway;
  private readonly live: BillingGateway | null;

  constructor(transaction: BusinessTransaction) {
    this.fake = new FakeBillingGateway(transaction);
    this.live =
      this.mode === 'stripe'
        ? new StripeBillingGateway(
            env.STRIPE_SECRET_KEY!,
            env.STRIPE_PUBLISHABLE_KEY ?? null,
          )
        : null;
  }

  /** 使っていない環境では null */
  current(): BillingGateway | null {
    return this.mode === 'fake' ? this.fake : this.live;
  }
  must(): BillingGateway {
    const gateway = this.current();
    if (!gateway) throw unavailable('NOT_CONFIGURED', 'payments are off');
    return gateway;
  }
  of(provider: GatewayProvider): BillingGateway {
    if (provider === 'mock') return this.fake;
    if (!this.live) throw unavailable('NOT_CONFIGURED', 'payments are off');
    return this.live;
  }
  /** 発行済みの請求書は、発行した相手で最後まで進める */
  ofInvoice(providerInvoiceId: string): BillingGateway {
    return this.of(
      providerInvoiceId.startsWith('in_mock_') ? 'mock' : 'stripe',
    );
  }
}
