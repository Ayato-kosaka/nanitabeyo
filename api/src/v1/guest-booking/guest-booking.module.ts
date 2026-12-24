import { Module } from '@nestjs/common';
import { BusinessCoreModule } from '../../core/business/business-core.module';
import { LedgerCoreModule } from '../../core/ledger';
import { GuestAvailability } from './guest-availability';
import { GuestBookingController } from './guest-booking.controller';
import { GuestStores } from './guest-stores';

/** #2194 客が予約する口。店向けの鍵を持たない人が呼ぶので、`/v1/business` の外に置く */
@Module({
  imports: [BusinessCoreModule, LedgerCoreModule],
  controllers: [GuestBookingController],
  providers: [GuestStores, GuestAvailability],
  exports: [GuestStores, GuestAvailability],
})
export class GuestBookingModule {}
