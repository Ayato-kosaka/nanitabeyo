import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../core/ledger';
import { ChannelsModule } from '../../v1/business/channels/channels.module';
import { MessagingModule } from '../../v1/business/messaging/messaging.module';
import { GuestNoticesModule } from '../../v1/guest-notices/guest-notices.module';
import { InternalBookingController } from './internal-booking.controller';

@Module({
  imports: [
    LedgerCoreModule,
    MessagingModule,
    ChannelsModule,
    GuestNoticesModule,
  ],
  controllers: [InternalBookingController],
})
export class InternalBookingModule {}
