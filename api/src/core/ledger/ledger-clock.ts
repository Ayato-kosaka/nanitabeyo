import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import {
  type DueCommand,
  dueCommands,
  judgedKey,
} from '@shared/domain/ledger/clock';
import { BusinessTransaction } from '../business/business-transaction';
import { uuidFrom } from '../business/content-hash';
import { readDbError } from '../business/db-error';
import { AppLoggerService } from '../logger/logger.service';
import { DeviceWatcher } from './device-watcher';
import { LedgerRepository } from './ledger.repository';
import { LedgerWriter } from './ledger-writer';

type StoreDay = { storeId: string; serviceDate: string };
/** 断られた操作は、同じ版のままでもこの間隔でもう一度試す */
const RETRY_MS = 10 * 60_000;

/**
 * #2194 時刻が来たら台帳にすること（仮押さえの期限・返事の期限・延長・自動の退店・毎日の締め）。
 *
 * 【設計】何をするかは shared/domain/ledger/clock.ts が決める。ここは «いま見るべき店と日» を探して、
 * 出てきた操作を LedgerWriter に渡すだけ。1 分ごとに呼ばれる。操作の鍵は «見た版と操作» から決まるので、
 * 同時に 2 つ走っても・途中で落ちてやり直しても、履歴・受信箱・外への送信は 1 回ぶんになる。
 */

@Injectable()
export class LedgerClock implements OnModuleDestroy {
  private isStopping = false;

  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerRepository,
    private readonly writer: LedgerWriter,
    private readonly devices: DeviceWatcher,
    private readonly logger: AppLoggerService,
  ) {}

  onModuleDestroy(): void {
    this.isStopping = true;
  }

  /** 全部の店の、時刻が来たぶん。1 つの店でつまずいても、ほかの店は進める */
  async runAll(nowMs = Date.now()): Promise<{ applied: number }> {
    let applied = 0;
    await this.devices.runAll(nowMs);
    for (const day of await this.findDays(nowMs)) {
      if (this.isStopping) break;
      try {
        applied += await this.run(day, nowMs);
      } catch (error) {
        this.logger.error('LedgerClockFailed', 'runAll', {
          storeId: day.storeId,
          serviceDate: day.serviceDate,
          // 文には行の中身が入りうるので、種類だけを残す
          name: (error as Error).name,
          sqlState: readDbError(error)?.sqlState ?? null,
        });
      }
    }
    return { applied };
  }

  async run(
    { storeId, serviceDate }: StoreDay,
    nowMs = Date.now(),
    isWanted: (due: DueCommand) => boolean = () => true,
  ): Promise<number> {
    const state = await this.ledger.loadState(
      this.transaction.db,
      storeId,
      serviceDate,
      0,
    );
    let applied = 0;
    for (const due of dueCommands(state, nowMs).filter(isWanted)) {
      const result = await this.writer.write({
        storeId,
        serviceDate,
        mutationId: uuidFrom(
          'clock',
          ...judgedKey(state, due.command),
          Math.floor(nowMs / RETRY_MS),
        ),
        command: due.command,
        channel: 'staff',
        actor: { kind: 'system', job: 'clock' },
        occurredMs: due.dueMs,
      });
      if (result.outcome !== 'rejected' && !result.isRepeat) applied += 1;
    }
    return applied;
  }

  /**
   * 期限の過ぎた仮押さえだけを片付ける。1 分ごとの処理を待たずに、次の客がその席を取れるように、
   * 客の予約を書く直前に呼ぶ。片付けるものが無いときは SQL 1 本で終わる
   */
  async releaseHolds(storeId: string, serviceDate: string): Promise<void> {
    const rows = await this.transaction.db.$queryRaw<{ date: string }[]>`
      SELECT DISTINCT to_char(x.service_date, 'YYYY-MM-DD') AS date FROM booking.reservations x
      WHERE x.store_id = ${storeId}::uuid AND x.status = 'hold' AND x.hold_expires_at <= now()
        AND x.service_date BETWEEN ${serviceDate}::text::date - 1 AND ${serviceDate}::text::date + 1`;
    for (const { date } of rows) {
      await this.run(
        { storeId, serviceDate: date },
        Date.now(),
        ({ command }) =>
          command.type === 'reservation.action' &&
          command.cancelReason === 'hold_expired',
      );
    }
  }

  /** 時刻が来ていそうな店と日。広めに拾い、本当にすることがあるかは 1 日ぶんを読んで決める */
  private findDays(nowMs: number): Promise<StoreDay[]> {
    const now = new Date(nowMs);
    return this.transaction.db.$queryRaw<StoreDay[]>`
      WITH open_stores AS (
        SELECT s.id, t.auto_leave_minutes_after_paid AS leave_minutes, t.freeze_minutes_before_open AS freeze_minutes,
          ${now}::timestamptz AT TIME ZONE s.timezone AS local_now,
          ((${now}::timestamptz AT TIME ZONE s.timezone) - make_interval(hours => GREATEST(t.day_end_hour - 24, 0)))::date AS today
        FROM business.stores s JOIN booking.store_settings t ON t.store_id = s.id
        WHERE s.status <> 'closed'
      ),
      -- #2298 席割りの確定は最大 2 日前まで早められるので、2 日先の営業日まで見る。minute はその日の 0 時からの分
      freezing AS (
        SELECT o.id, o.freeze_minutes, o.today + ahead AS day,
          EXTRACT(epoch FROM o.local_now - (o.today + ahead)::timestamp) / 60 AS minute
        FROM open_stores o CROSS JOIN generate_series(0, 2) AS ahead
      )
      SELECT x.store_id AS "storeId", to_char(x.service_date, 'YYYY-MM-DD') AS "serviceDate"
      FROM booking.reservations x JOIN open_stores o ON o.id = x.store_id
      WHERE (x.status = 'hold' AND x.hold_expires_at <= ${now})
        OR (x.status = 'requested' AND x.request_expires_at <= ${now})
        OR (x.status IN ('seated', 'paid') AND x.end_at <= ${now})
        OR (x.status = 'paid' AND x.paid_at + make_interval(mins => o.leave_minutes) <= ${now})
      UNION
      SELECT w.store_id, to_char(w.service_date, 'YYYY-MM-DD') FROM booking.waitlist w JOIN open_stores o ON o.id = w.store_id
      WHERE w.status = 'notified' AND w.offer_expires_at <= ${now}
      UNION
      SELECT f.id, to_char(f.day, 'YYYY-MM-DD') FROM freezing f
      WHERE (
          f.minute >= (SELECT min(p.start_minute) FROM booking.service_periods p WHERE p.store_id = f.id AND p.is_active) - f.freeze_minutes
          -- 特別営業は 0 時より前には始まらないので、それより早い日は見ない
          OR (f.minute >= -f.freeze_minutes
            AND EXISTS (SELECT 1 FROM booking.calendar_overrides v WHERE v.store_id = f.id AND v.service_date = f.day))
        )
        AND NOT EXISTS (SELECT 1 FROM booking.service_days d
          WHERE d.store_id = f.id AND d.service_date = f.day AND d.state <> 'open')
      ORDER BY 1, 2`;
  }
}
