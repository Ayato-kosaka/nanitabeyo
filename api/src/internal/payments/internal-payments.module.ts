import { Module } from '@nestjs/common';
import { BillingModule } from '../../v1/business/billing/billing.module';
import { PaymentsModule } from '../../v1/business/payments/payments.module';
import { InternalPaymentsController } from './internal-payments.controller';

@Module({
  imports: [PaymentsModule, BillingModule],
  controllers: [InternalPaymentsController],
})
export class InternalPaymentsModule {}
