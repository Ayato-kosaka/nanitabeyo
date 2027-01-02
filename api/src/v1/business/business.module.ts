import { Module } from '@nestjs/common';
import { BusinessCoreModule } from '../../core/business/business-core.module';
import { AlertsModule } from './alerts/alerts.module';
import { AdsModule } from './ads/ads.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { AuditModule } from './audit/audit.module';
import { BillingModule } from './billing/billing.module';
import { BookingMemoModule } from './booking-memo/booking-memo.module';
import { BookingModule } from './booking/booking.module';
import { GuestsModule } from './guests/guests.module';
import { CompanyModule } from './company/company.module';
import { ContentModule } from './content/content.module';
import { CouponsModule } from './coupons/coupons.module';
import { PublicCouponsModule } from './coupons/public-coupons.module';
import { ExportsModule } from './exports/exports.module';
import { IdentityModule } from './identity/identity.module';
import { LeadsModule } from './leads/leads.module';
import { LedgerModule } from './ledger/ledger.module';
import { MediaModule } from './media/media.module';
import { ChannelsModule } from './channels/channels.module';
import { InboxModule } from './inbox/inbox.module';
import { MessagingModule } from './messaging/messaging.module';
import { MenusModule } from './menus/menus.module';
import { PosConnectionModule } from './partner/pos-connection.module';
import { PaymentsModule } from './payments/payments.module';
import { SeatingModule } from './seating/seating.module';
import { StoresModule } from './stores/stores.module';
import { SupportModule } from './support/support.module';
import { VoiceModule } from './voice/voice.module';

/** #2194 店向けの口（/v1/business）。業務の範囲ごとに 1 モジュールを足す */
@Module({
  imports: [
    BusinessCoreModule,
    IdentityModule,
    CompanyModule,
    AlertsModule,
    SupportModule,
    AuditModule,
    LedgerModule,
    BookingModule,
    BookingMemoModule,
    SeatingModule,
    GuestsModule,
    MessagingModule,
    InboxModule,
    ChannelsModule,
    MediaModule,
    MenusModule,
    ContentModule,
    PaymentsModule,
    BillingModule,
    StoresModule,
    VoiceModule,
    AdsModule,
    AnalyticsModule,
    CouponsModule,
    PublicCouponsModule,
    ExportsModule,
    LeadsModule,
    PosConnectionModule,
  ],
})
export class BusinessModule {}
