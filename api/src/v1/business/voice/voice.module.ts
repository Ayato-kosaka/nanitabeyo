import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../../core/ledger';
import { GuestBookingModule } from '../../guest-booking/guest-booking.module';
import { PaymentsModule } from '../payments/payments.module';
import { VoiceCallsService } from './voice-calls.service';
import { VoiceController } from './voice.controller';
import { VoiceLedgers } from './voice-ledger';
import { VoiceSettingsService } from './voice-settings.service';
import { VoiceStoreService } from './voice-store.service';
import { VoiceSweepController } from './voice-sweep.controller';
import { VoiceTransfer } from './voice-transfer';

/** #2194 電話の AI */
@Module({
  imports: [LedgerCoreModule, GuestBookingModule, PaymentsModule],
  controllers: [VoiceController, VoiceSweepController],
  providers: [
    VoiceStoreService,
    VoiceLedgers,
    VoiceTransfer,
    VoiceCallsService,
    VoiceSettingsService,
  ],
})
export class VoiceModule {}
