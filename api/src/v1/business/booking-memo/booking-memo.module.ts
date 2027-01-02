import { Module } from '@nestjs/common';
import { BusinessCoreModule } from '../../../core/business/business-core.module';
import { env } from '../../../core/config/env';
import { AssistantQuota } from '../menus/assistant/assistant-quota';
import { BookingMemoController } from './booking-memo.controller';
import { BookingMemoService } from './booking-memo.service';
import { MemoCompleter, NoMemoCompleter } from './memo-completer';
import { chooseTranscriber, MemoTranscriber } from './memo-transcriber';

@Module({
  imports: [BusinessCoreModule],
  controllers: [BookingMemoController],
  providers: [
    BookingMemoService,
    AssistantQuota,
    { provide: MemoTranscriber, useFactory: () => chooseTranscriber(env) },
    { provide: MemoCompleter, useClass: NoMemoCompleter },
  ],
})
export class BookingMemoModule {}
