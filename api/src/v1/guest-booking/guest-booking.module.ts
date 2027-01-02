import { Module } from '@nestjs/common';
import { BusinessCoreModule } from '../../core/business/business-core.module';
import { LedgerCoreModule } from '../../core/ledger';
import { LoggerModule } from '../../core/logger/logger.module';
import { CouponsModule } from '../business/coupons/coupons.module';
import { PaymentsModule } from '../business/payments/payments.module';
import { DeclinedRequests } from './declined-requests';
import { GuestAvailability } from './guest-availability';
import { GuestBookingController } from './guest-booking.controller';
import { GuestBookingService } from './guest-booking.service';
import { GuestCourses } from './guest-courses';
import { GuestLedger } from './guest-ledger';
import { GuestReservationController } from './guest-reservation.controller';
import { GuestReservationsService } from './guest-reservations.service';
import { GuestStores } from './guest-stores';
import { GuestWaitlistService } from './guest-waitlist.service';

/**
 * #2194 客が予約する口。店向けの鍵を持たない人が呼ぶので、`/v1/business` の外に置く。
 * AI・電話も、予約を作る・変える・待ちに入れるときは、ここの Service を呼ぶ（規則を 2 つに分けない）
 */
@Module({
  imports: [
    BusinessCoreModule,
    LedgerCoreModule,
    LoggerModule,
    PaymentsModule,
    CouponsModule,
  ],
  controllers: [GuestBookingController, GuestReservationController],
  providers: [
    GuestStores,
    GuestAvailability,
    GuestCourses,
    GuestLedger,
    DeclinedRequests,
    GuestBookingService,
    GuestReservationsService,
    GuestWaitlistService,
  ],
  exports: [
    GuestStores,
    GuestAvailability,
    DeclinedRequests,
    GuestBookingService,
    GuestReservationsService,
    GuestWaitlistService,
  ],
})
export class GuestBookingModule {}
