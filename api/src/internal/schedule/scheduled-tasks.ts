import type { Type } from '@nestjs/common';
import { VoiceSweepController } from '../../v1/business/voice/voice-sweep.controller';
import { InternalMenusController } from '../../v1/business/menus/internal-menus.controller';
import { InternalAdsController } from '../ads/internal-ads.controller';
import { InternalAlertsController } from '../alerts/internal-alerts.controller';
import { InternalAnalyticsController } from '../analytics/internal-analytics.controller';
import { InternalBookingController } from '../booking/internal-booking.controller';
import { InternalLeadsController } from '../leads/internal-leads.controller';
import { InternalOrganizationsController } from '../organizations/internal-organizations.controller';
import { InternalPaymentsController } from '../payments/internal-payments.controller';
import { InternalStaticMasterController } from '../static-master/internal-static-master.controller';
import { InternalStoresController } from '../stores/internal-stores.controller';

export type ScheduledTask = {
  /** `internal/` から先の道。ログと、手で 1 つだけ呼ぶときの名前 */
  path: string;
  /** 日本時間の 0 時から数えて、この分数で割り切れる時刻に動かす */
  everyMinutes: number;
  /** 1 日に 1 回の処理を、毎日の締めと重ならない時刻へずらす */
  offsetMinutes?: number;
  run: (find: <T>(type: Type<T>) => Promise<T>) => Promise<unknown>;
};

const HOUR = 60;
const DAY = 24 * HOUR;

/**
 * #2194 定期処理の一覧。**足すときは、口を作ってここに 1 行書く。** Cloud Scheduler は触らない。
 *
 * 【設計】Cloud Scheduler のジョブは «1 分ごとに /internal/schedule/run» の 1 件だけにしてある。
 * 処理ごとにジョブを作ると、環境ごとに 10 件を超える設定が要り、作り忘れても誰も気づかない
 * （動いていないことは、保存期間を過ぎた個人情報が残る形でしか現れない）。
 * どれも «何度呼んでもよい・間が空いても次に追いつく» 作りなので、1 回抜けても困らない。
 *
 * 上から順に動かす。待たせると客に見えるものを先に置く。
 */
export const SCHEDULED_TASKS: readonly ScheduledTask[] = [
  {
    path: 'booking/clock/run',
    everyMinutes: 1,
    run: async (find) => (await find(InternalBookingController)).runClock(),
  },
  {
    path: 'booking/outbox/drain',
    everyMinutes: 1,
    run: async (find) => (await find(InternalBookingController)).drainOutbox(),
  },
  {
    path: 'booking/channels/sweep',
    everyMinutes: 1,
    run: async (find) =>
      (await find(InternalBookingController)).sweepChannels(),
  },
  {
    path: 'menus/publish-due',
    everyMinutes: 1,
    run: async (find) => (await find(InternalMenusController)).publishDue(),
  },
  {
    path: 'alerts/run',
    everyMinutes: 1,
    run: async (find) => (await find(InternalAlertsController)).run(),
  },
  {
    path: 'payments/tick',
    everyMinutes: 5,
    run: async (find) => (await find(InternalPaymentsController)).tick(),
  },
  {
    path: 'booking/reminders',
    everyMinutes: 10,
    run: async (find) =>
      (await find(InternalBookingController)).sweepReminders(),
  },
  {
    path: 'voice/sweep',
    everyMinutes: 10,
    run: async (find) => (await find(VoiceSweepController)).sweep(),
  },
  {
    path: 'alerts/daily-lists',
    everyMinutes: 10,
    run: async (find) => (await find(InternalAlertsController)).dailyLists(),
  },
  {
    path: 'organizations/owner-transfers',
    everyMinutes: 10,
    run: async (find) =>
      (await find(InternalOrganizationsController)).settleOwnerTransfers(),
  },
  {
    path: 'static-master/publish-config',
    everyMinutes: 10,
    run: async (find) =>
      (await find(InternalStaticMasterController)).publishConfig(),
  },
  {
    path: 'ads/tick',
    everyMinutes: 10,
    run: async (find) => (await find(InternalAdsController)).tick(),
  },
  {
    path: 'payments/hourly',
    everyMinutes: HOUR,
    offsetMinutes: 7,
    run: async (find) => (await find(InternalPaymentsController)).hourly(),
  },
  {
    path: 'payments/billing',
    everyMinutes: DAY,
    offsetMinutes: 3 * HOUR + 10,
    run: async (find) => (await find(InternalPaymentsController)).billing(),
  },
  {
    path: 'booking/visit-followups',
    everyMinutes: HOUR,
    offsetMinutes: 23,
    run: async (find) => (await find(InternalBookingController)).sweepVisits(),
  },
  {
    path: 'booking/channels/reconcile',
    everyMinutes: HOUR,
    offsetMinutes: 41,
    run: async (find) =>
      (await find(InternalBookingController)).reconcileChannels(),
  },
  {
    path: 'booking/guests/practice',
    everyMinutes: HOUR,
    offsetMinutes: 13,
    run: async (find) =>
      (await find(InternalBookingController)).linkPracticeGuests(),
  },
  {
    path: 'booking/guests/retention',
    everyMinutes: HOUR,
    offsetMinutes: 47,
    run: async (find) =>
      (await find(InternalBookingController)).sweepRetention(),
  },
  {
    path: 'analytics/rollup',
    everyMinutes: DAY,
    offsetMinutes: 5 * HOUR + 20,
    run: async (find) => (await find(InternalAnalyticsController)).rollup(),
  },
  {
    path: 'stores/documents/purge',
    everyMinutes: DAY,
    offsetMinutes: 5 * HOUR + 40,
    run: async (find) =>
      (await find(InternalStoresController)).purgeDocuments(),
  },
  {
    path: 'stores/practice/refresh',
    everyMinutes: DAY,
    offsetMinutes: 5 * HOUR + 5,
    run: async (find) =>
      (await find(InternalStoresController)).refreshPractice(),
  },
  {
    path: 'stores/imports/purge',
    everyMinutes: DAY,
    offsetMinutes: 4 * HOUR + 25,
    run: async (find) => (await find(InternalStoresController)).purgeImports(),
  },
  {
    path: 'leads/purge',
    everyMinutes: DAY,
    offsetMinutes: 5 * HOUR + 50,
    run: async (find) => (await find(InternalLeadsController)).purge(),
  },
  {
    path: 'alerts/purge',
    everyMinutes: DAY,
    offsetMinutes: 5 * HOUR + 50,
    run: async (find) => (await find(InternalAlertsController)).purge(),
  },
  {
    path: 'organizations/purge',
    everyMinutes: DAY,
    offsetMinutes: 5 * HOUR + 55,
    run: async (find) => (await find(InternalOrganizationsController)).purge(),
  },
];

const JST_OFFSET_MINUTES = 9 * HOUR;

/** その時刻に動かすもの */
export function tasksDueAt(
  nowMs: number,
  tasks: readonly ScheduledTask[] = SCHEDULED_TASKS,
): ScheduledTask[] {
  const minute = Math.floor(nowMs / 60_000) + JST_OFFSET_MINUTES;
  return tasks.filter(
    (task) => (minute - (task.offsetMinutes ?? 0)) % task.everyMinutes === 0,
  );
}
