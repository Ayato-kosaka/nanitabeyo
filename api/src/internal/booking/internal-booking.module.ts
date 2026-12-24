import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../core/ledger';
import { MessagingModule } from '../../v1/business/messaging/messaging.module';
import { InternalBookingController } from './internal-booking.controller';

@Module({
  imports: [LedgerCoreModule, MessagingModule],
  controllers: [InternalBookingController],
})
export class InternalBookingModule {}
