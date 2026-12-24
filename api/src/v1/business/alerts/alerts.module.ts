import { Module } from '@nestjs/common';
import { MessagingModule } from '../messaging/messaging.module';
import { AlertComposer } from './alert-composer';
import { AlertDeliveryService } from './alert-delivery.service';
import { AlertInboxService } from './alert-inbox.service';
import { AlertRecipientsService } from './alert-recipients.service';
import { AlertSettingsService } from './alert-settings.service';
import { AlertSweepService } from './alert-sweep.service';
import {
  AlertSettingsController,
  MyAlertsController,
} from './alerts.controller';

/** #2194 店舗の担当者への通知。お客様への連絡は messaging */
@Module({
  imports: [MessagingModule],
  controllers: [AlertSettingsController, MyAlertsController],
  providers: [
    AlertComposer,
    AlertDeliveryService,
    AlertInboxService,
    AlertRecipientsService,
    AlertSettingsService,
    AlertSweepService,
  ],
  exports: [AlertRecipientsService, AlertSweepService, AlertDeliveryService],
})
export class AlertsModule {}
