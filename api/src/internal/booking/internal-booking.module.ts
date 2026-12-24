import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../core/ledger';
import { ChannelsModule } from '../../v1/business/channels/channels.module';
import { MessagingModule } from '../../v1/business/messaging/messaging.module';
import { InternalBookingController } from './internal-booking.controller';

@Module({
  imports: [LedgerCoreModule, MessagingModule, ChannelsModule],
  controllers: [InternalBookingController],
})
export class InternalBookingModule {}
