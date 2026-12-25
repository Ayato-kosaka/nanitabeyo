// api/src/internal/internal.module.ts
//
// 内部エンドポイント全体をまとめるモジュール
//

import { Module } from '@nestjs/common';
import { InternalAdsModule } from './ads/internal-ads.module';
import { InternalAlertsModule } from './alerts/internal-alerts.module';
import { InternalBookingModule } from './booking/internal-booking.module';
import { InternalDishesModule } from './dishes/dishes.module';
import { InternalLeadsModule } from './leads/internal-leads.module';
import { ResizeImageModule } from './resize-image/resize-image.module';
import { InternalNotificationsModule } from './notifications/notifications.module';
import { InternalOrganizationsModule } from './organizations/internal-organizations.module';
import { InternalAnalyticsModule } from './analytics/internal-analytics.module';
import { InternalPaymentsModule } from './payments/internal-payments.module';
import { ScheduleModule } from './schedule/schedule.module';
import { InternalStaticMasterModule } from './static-master/internal-static-master.module';
import { InternalStoresModule } from './stores/internal-stores.module';
import { TranscoderWebhookModule } from './transcoder/transcoder-webhook.module';

@Module({
  imports: [
    InternalAdsModule,
    InternalAlertsModule,
    InternalBookingModule,
    InternalDishesModule,
    InternalLeadsModule,
    ResizeImageModule,
    InternalNotificationsModule,
    InternalOrganizationsModule,
    InternalAnalyticsModule,
    InternalPaymentsModule,
    ScheduleModule,
    InternalStaticMasterModule,
    InternalStoresModule,
    TranscoderWebhookModule,
  ],
})
export class InternalModule {}
