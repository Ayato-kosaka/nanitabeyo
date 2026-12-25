import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../../core/ledger';
import { GuestBookingModule } from '../../guest-booking/guest-booking.module';
import { PaymentsModule } from '../payments/payments.module';
import { LineGateway } from './live/line-gateway';
import { LiveCallsService } from './live/live-calls.service';
import { LiveConfig } from './live/live-config';
import { PhoneCallsService } from './phone/phone-calls.service';
import { PhoneConfig } from './phone/phone-config';
import { VonageWebhooksController } from './phone/vonage-webhooks.controller';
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
  controllers: [
    VoiceController,
    VoiceSweepController,
    VonageWebhooksController,
  ],
  providers: [
    VoiceStoreService,
    VoiceLedgers,
    VoiceTransfer,
    VoiceCallsService,
    VoiceSettingsService,
    LiveConfig,
    LiveCallsService,
    LineGateway,
    PhoneConfig,
    PhoneCallsService,
  ],
})
export class VoiceModule {}
