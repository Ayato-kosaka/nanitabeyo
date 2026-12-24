import {
  Controller,
  HttpCode,
  InternalServerErrorException,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { AppLoggerService } from '../../core/logger/logger.service';
import { OIDCGuard } from '../oidc.guard';
import { type ScheduledTask, tasksDueAt } from './scheduled-tasks';

/** #2194 定期処理の入口。Cloud Scheduler が 1 分ごとに呼ぶ */
@Controller('internal/schedule')
@UseGuards(OIDCGuard)
export class ScheduleController {
  constructor(
    private readonly modules: ModuleRef,
    private readonly logger: AppLoggerService,
  ) {}

  /** 1 つが失敗しても残りは動かす。失敗があれば 500 にして、Cloud Scheduler の側でも分かるようにする */
  @Post('run')
  @HttpCode(200)
  async run(): Promise<{ ran: string[] }> {
    return this.runTasks(tasksDueAt(Date.now()));
  }

  async runTasks(tasks: readonly ScheduledTask[]): Promise<{ ran: string[] }> {
    const failed: string[] = [];
    for (const task of tasks) {
      try {
        await task.run((type) =>
          this.modules.resolve(type, undefined, { strict: false }),
        );
      } catch (error) {
        failed.push(task.path);
        this.logger.error('ScheduledTaskFailed', 'ScheduleController', {
          path: task.path,
          name: error instanceof Error ? error.name : 'Unknown',
          message: error instanceof Error ? error.message : undefined,
        });
      }
    }
    if (failed.length > 0) {
      throw new InternalServerErrorException(
        `scheduled tasks failed: ${failed.join(', ')}`,
      );
    }
    return { ran: tasks.map((task) => task.path) };
  }
}
