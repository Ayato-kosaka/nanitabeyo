import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ModuleRef } from '@nestjs/core';
import type { AppLoggerService } from '../../core/logger/logger.service';
import { ScheduleController } from './schedule.controller';
import {
  SCHEDULED_TASKS,
  type ScheduledTask,
  tasksDueAt,
} from './scheduled-tasks';

/** 出来事が起きたときに呼ばれる口（Cloud Tasks・Pub/Sub）。定期には動かさない */
const CALLED_BY_EVENTS = [
  'dishes/create',
  'notifications/process',
  'resize-image',
  'schedule/run',
  'transcoder/webhook',
];
const SRC = resolve(__dirname, '../..');
const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.controller.ts'))
  .map((name) => readFileSync(join(SRC, name), 'utf8'));
const internalRoutes = sources.flatMap((source) => {
  const base = /@Controller\('internal\/([^']+)'\)/.exec(source)?.[1];
  if (!base) return [];
  return [...source.matchAll(/@Post\((?:'([^']+)')?\)/g)].map(([, path]) =>
    path ? `${base}/${path}` : base,
  );
});
const jst = (clock: string) => Date.parse(`2026-12-25T${clock}+09:00`);
const pathsAt = (clock: string) => tasksDueAt(jst(clock)).map((t) => t.path);

describe('定期処理', () => {
  it('内部の口は、定期の一覧か «出来事で呼ばれるもの» のどちらかに載っている', () => {
    const listed = [
      ...SCHEDULED_TASKS.map((task) => task.path),
      ...CALLED_BY_EVENTS,
    ];
    expect([...internalRoutes].sort()).toEqual([...listed].sort());
  });

  it('時刻に応じて動かす', () => {
    expect(pathsAt('12:01:30')).toEqual([
      'booking/clock/run',
      'booking/outbox/drain',
      'booking/channels/sweep',
      'menus/publish-due',
      'alerts/run',
    ]);
    expect(pathsAt('12:05:00')).toContain('payments/tick');
    expect(pathsAt('12:07:00')).toContain('payments/hourly');
    expect(pathsAt('05:20:59')).toContain('analytics/rollup');
    expect(pathsAt('05:21:00')).not.toContain('analytics/rollup');
  });

  it('1 日に動く回数が、決めた間隔と合う', () => {
    const counts = new Map<string, number>();
    for (let minute = 0; minute < 24 * 60; minute++) {
      for (const task of tasksDueAt(jst('00:00:00') + minute * 60_000)) {
        counts.set(task.path, (counts.get(task.path) ?? 0) + 1);
      }
    }
    for (const task of SCHEDULED_TASKS) {
      expect([task.path, counts.get(task.path)]).toEqual([
        task.path,
        (24 * 60) / task.everyMinutes,
      ]);
    }
  });

  it('1 つが失敗しても残りを動かし、失敗したことを返す', async () => {
    const calls: string[] = [];
    const task = (path: string, run: () => void): ScheduledTask => ({
      path,
      everyMinutes: 1,
      run: async () => {
        calls.push(path);
        run();
      },
    });
    const error = jest.fn();
    const controller = new ScheduleController(
      {} as ModuleRef,
      { error } as unknown as AppLoggerService,
    );
    const broken = task('a', () => {
      throw new Error('boom');
    });
    const fine = task('b', () => undefined);
    await expect(controller.runTasks([broken, fine])).rejects.toThrow(
      'scheduled tasks failed: a',
    );
    expect(calls).toEqual(['a', 'b']);
    expect(error).toHaveBeenCalledTimes(1);
    await expect(controller.runTasks([fine])).resolves.toEqual({ ran: ['b'] });
  });
});
