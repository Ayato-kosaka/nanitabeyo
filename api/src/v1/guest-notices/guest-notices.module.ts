import { Module } from '@nestjs/common';
import { BusinessCoreModule } from '../../core/business/business-core.module';
import { LedgerCoreModule } from '../../core/ledger';
import { GuestBookingModule } from '../guest-booking/guest-booking.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { GuestNoticesService } from './guest-notices.service';

/** #2194 アプリから予約した人への通知（プッシュ通知・お知らせの一覧・来店後のお願い） */
@Module({
  imports: [
    BusinessCoreModule,
    LedgerCoreModule,
    GuestBookingModule,
    NotificationsModule,
  ],
  providers: [GuestNoticesService],
  exports: [GuestNoticesService],
})
export class GuestNoticesModule {}
