import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../core/ledger';
import { InternalBookingController } from './internal-booking.controller';

@Module({
  imports: [LedgerCoreModule],
  controllers: [InternalBookingController],
})
export class InternalBookingModule {}
