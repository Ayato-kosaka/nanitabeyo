import { Module, type OnModuleInit } from '@nestjs/common';
import type { Prisma } from '../../../../../shared/prisma/client';
import { BusinessCoreModule } from '../../../core/business/business-core.module';
import {
  LedgerCoreModule,
  type OutboxEntry,
  type OutboxPlanner,
  OutboxRegistry,
} from '../../../core/ledger';
import { LoggerModule } from '../../../core/logger/logger.module';
import { GuestStores } from '../../guest-booking/guest-stores';
import { BookingPayments } from './booking-payments';
import { PaymentGateways } from './gateway/payment-gateways';
import { GuestPayController } from './guest-pay.controller';
import { GuestPayService } from './guest-pay.service';
import { PaymentAccounts } from './payment-accounts';
import { PaymentJobs } from './payment-jobs.service';
import { PaymentNotices } from './payment-notices';
import { PaymentPolicies } from './payment-policies';
import {
  PaymentAccountController,
  PaymentPoliciesController,
  ReservationPaymentsController,
} from './payments.controller';
import { PaymentsStore } from './payments.store';
import { ProviderEvents } from './provider-events.service';
import { ReservationPayments } from './reservation-payments.service';
import { Settlement } from './settlement.service';
import { StripeWebhooksController } from './stripe-webhooks.controller';

const SETTLE = 'payment.settle';

/** 台帳で予約が動いたら、その予約のお金を合わせ直す。お金の無い予約では何も積まない */
export const planSettle: OutboxPlanner = ({ patch, after, before }) => {
  const ids = new Set(
    patch.flatMap((op) => (op.table === 'reservations' ? [idOf(op)] : [])),
  );
  return [...ids].flatMap((id): OutboxEntry[] => {
    const now = after.reservations[id];
    const was = before.reservations[id];
    if (!now || now.paymentStatus === 'none') return [];
    const isChanged =
      !was ||
      was.status !== now.status ||
      was.startMs !== now.startMs ||
      was.partySize !== now.partySize;
    return isChanged
      ? [
          {
            topic: SETTLE,
            payload: { reservationId: id } satisfies Prisma.InputJsonObject,
            coalesceKey: `${SETTLE}:${id}`,
          },
        ]
      : [];
  });
};
const idOf = (op: { op: string; id?: string; row?: { id: string } }) =>
  op.id ?? op.row!.id;

/** #2197 お金（予約のカード・前払い・キャンセル料・返金・受取口座） */
@Module({
  imports: [BusinessCoreModule, LedgerCoreModule, LoggerModule],
  controllers: [
    PaymentPoliciesController,
    ReservationPaymentsController,
    PaymentAccountController,
    GuestPayController,
    StripeWebhooksController,
  ],
  providers: [
    GuestStores,
    PaymentGateways,
    PaymentAccounts,
    PaymentPolicies,
    PaymentsStore,
    PaymentNotices,
    Settlement,
    BookingPayments,
    GuestPayService,
    ReservationPayments,
    ProviderEvents,
    PaymentJobs,
  ],
  exports: [BookingPayments, PaymentJobs, PaymentPolicies, ProviderEvents],
})
export class PaymentsModule implements OnModuleInit {
  constructor(
    private readonly outbox: OutboxRegistry,
    private readonly settlement: Settlement,
  ) {}

  onModuleInit(): void {
    this.outbox.plan(planSettle);
    this.outbox.handle(SETTLE, async ({ payload }) => {
      await this.settlement.settle(payload.reservationId as string);
    });
  }
}
