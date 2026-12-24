import { Module } from '@nestjs/common';
import { ScheduleController } from './schedule.controller';

/** 動かす処理はそれぞれのモジュールが持つ（一覧は `scheduled-tasks.ts`） */
@Module({ controllers: [ScheduleController] })
export class ScheduleModule {}
