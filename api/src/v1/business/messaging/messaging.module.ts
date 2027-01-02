import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../../core/ledger';
import { GuestsModule } from '../guests/guests.module';
import { BroadcastsService } from './broadcasts.service';
import { DeliveryConfig } from './delivery/delivery-config';
import { DeliveryResultsService } from './delivery/delivery-results.service';
import { DeliveryWebhooksController } from './delivery/delivery-webhooks.controller';
import { chooseSender } from './delivery/routed-sender';
import { GuestCallRequests } from './guest-call-requests';
import { MessageComposer } from './message-composer';
import { MessageDeliveryService } from './message-delivery.service';
import { MessageSender, PracticeSender } from './message-sender';
import {
  BroadcastsController,
  MessagesController,
  PracticeMessagesController,
} from './messages.controller';
import { MessagesService } from './messages.service';
import { RemindersService } from './reminders.service';

/** #2194 客への連絡（確定・変更・取消・前日の確認・空いた知らせ） */
@Module({
  imports: [LedgerCoreModule, GuestsModule],
  controllers: [
    BroadcastsController,
    MessagesController,
    PracticeMessagesController,
    DeliveryWebhooksController,
  ],
  providers: [
    BroadcastsService,
    MessageComposer,
    MessageDeliveryService,
    MessagesService,
    RemindersService,
    GuestCallRequests,
    DeliveryConfig,
    DeliveryResultsService,
    PracticeSender,
    // 鍵の登録が済んだ経路だけを、実際の送信に切り替える
    {
      provide: MessageSender,
      useFactory: chooseSender,
      inject: [DeliveryConfig, PracticeSender],
    },
  ],
  exports: [
    MessageDeliveryService,
    RemindersService,
    MessageSender,
    DeliveryResultsService,
  ],
})
export class MessagingModule {}
