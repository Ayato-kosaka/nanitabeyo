import { ModuleRef } from '@nestjs/core';
import { AppLoggerService } from '../../src/core/logger/logger.service';
import { ScheduleController } from '../../src/internal/schedule/schedule.controller';
import { SCHEDULED_TASKS } from '../../src/internal/schedule/scheduled-tasks';
import { startTestApi, type TestApi } from './support/api';
import { createTestStore } from './support/store';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());

describe('定期処理', () => {
  it('どの処理も、店舗がある DB で最後まで動く', async () => {
    await createTestStore(api);
    const { ran } = await new ScheduleController(
      api.get(ModuleRef),
      api.get(AppLoggerService, { strict: false }),
    ).runTasks(SCHEDULED_TASKS);
    expect(ran).toEqual(SCHEDULED_TASKS.map((task) => task.path));
  });

  it('1 分ごとの呼び出しを受ける', async () => {
    const { status, data } = await api.caller()<{ ran: string[] }>(
      'post',
      '/internal/schedule/run',
    );
    expect([status, data.ran[0]]).toEqual([200, 'booking/clock/run']);
  });
});
