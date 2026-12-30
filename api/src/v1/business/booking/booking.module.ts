import { Module, type OnModuleInit } from '@nestjs/common';
import { LedgerCoreModule, OutboxRegistry } from '../../../core/ledger';
import { DeclinedRequests } from '../../guest-booking/declined-requests';
import { GuestBookingModule } from '../../guest-booking/guest-booking.module';
import { GuestsModule } from '../guests/guests.module';
import { AttendanceService } from './attendance.service';
import { HandoverNotesController } from './handover-notes.controller';
import { HandoverNotesService } from './handover-notes.service';
import { ReservationsController } from './reservations.controller';
import { ReservationsService } from './reservations.service';
import { StoreAvailabilityService } from './store-availability.service';

/** #2194 日をまたいで予約を読む口・空席の問い合わせ・申し送り・断った数 */
@Module({
  imports: [LedgerCoreModule, GuestBookingModule, GuestsModule],
  controllers: [ReservationsController, HandoverNotesController],
  providers: [
    AttendanceService,
    ReservationsService,
    StoreAvailabilityService,
    HandoverNotesService,
  ],
  // AI サービスからの操作（mcp）が、店舗の画面と同じ読み取りを使う
  exports: [ReservationsService, StoreAvailabilityService],
})
export class BookingModule implements OnModuleInit {
  constructor(
    private readonly outbox: OutboxRegistry,
    private readonly declined: DeclinedRequests,
  ) {}

  onModuleInit(): void {
    this.outbox.plan((written, tx) =>
      this.declined.recoverByStaff(written, tx),
    );
  }
}
