import { Module } from '@nestjs/common';
import { PaymentsModule } from '../../v1/business/payments/payments.module';
import { InternalPaymentsController } from './internal-payments.controller';

@Module({
  imports: [PaymentsModule],
  controllers: [InternalPaymentsController],
})
export class InternalPaymentsModule {}
