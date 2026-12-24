import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../../core/ledger';
import { GuestsModule } from '../guests/guests.module';
import { BroadcastsService } from './broadcasts.service';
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
  ],
  providers: [
    BroadcastsService,
    MessageComposer,
    MessageDeliveryService,
    MessagesService,
    RemindersService,
    // 送信の会社が決まったら、ここだけを替える
    { provide: MessageSender, useClass: PracticeSender },
  ],
  exports: [MessageDeliveryService, RemindersService, MessageSender],
})
export class MessagingModule {}
