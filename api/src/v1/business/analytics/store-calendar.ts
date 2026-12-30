import type { Span } from '@shared/domain/analytics';
import {
  type CalendarOverride,
  periodsFor,
  type ServicePeriod,
} from '@shared/domain/availability';
import { japaneseHolidayName } from '@shared/domain/holidays';
import { Prisma } from '../../../../../shared/prisma/client';
import type { Tx } from '../../../core/business';
import type { LedgerRepository } from '../../../core/ledger';
import { COLUMNS, selectList } from '../../../core/ledger/ledger-columns';
import { dateSql } from './store-day';

const { sql } = Prisma;

export type StoreCalendar = {
  periods: readonly ServicePeriod[];
  /** その日に営業する時間帯。休業日は空 */
  openOn: (date: string) => readonly ServicePeriod[];
  /** 休業日か。営業時間帯をまだ設定していない店舗では、休業日かどうかを判断できないので false */
  isClosedOn: (date: string) => boolean;
};

/**
 * 来店を受け付ける «時»（最後の入店の時刻まで）。
 * 閉店までの時間帯を並べると、必ず 0 の行や列ができる。
 */
export function entryHours(periods: readonly ServicePeriod[]): number[] {
  const hours = new Set<number>();
  for (const { startMinute, lastEntryMinute } of periods) {
    const last = Math.floor(lastEntryMinute / 60);
    for (let hour = Math.floor(startMinute / 60); hour <= last; hour++) {
      hours.add(hour);
    }
  }
  return [...hours].sort((a, b) => a - b);
}

/**
 * #2242 期間の営業日と営業時間。
 * 営業時間は «いまの設定» で数える。過ぎた日の設定は残していないので、時間を変えた店舗では、
 * それより前の日の営業時間も新しい設定で表示される。
 */
export async function readCalendar(
  db: Tx,
  ledger: LedgerRepository,
  storeId: string,
  spans: readonly Span[],
): Promise<StoreCalendar> {
  const store = sql`${storeId}::uuid`;
  const dates = Prisma.join(
    spans.map(
      ({ from, to }) =>
        sql`ovr.service_date BETWEEN ${dateSql(from)} AND ${dateSql(to)}`,
    ),
    ' OR ',
  );
  const [head, periods, overrides] = await Promise.all([
    ledger.readHead(db, storeId),
    db.$queryRaw<ServicePeriod[]>`
      SELECT ${selectList(COLUMNS.periods, 'per')} FROM booking.service_periods per
      WHERE per.store_id = ${store} AND per.is_active ORDER BY per.sort_order, per.start_minute`,
    db.$queryRaw<(CalendarOverride & { serviceDate: string })[]>`
      SELECT ovr.service_date::text AS "serviceDate", ${selectList(COLUMNS.overrides, 'ovr')}
      FROM booking.calendar_overrides ovr
      WHERE ovr.store_id = ${store} AND ovr.seat_type_id IS NULL AND (${dates})`,
  ]);
  const openOn = (date: string) =>
    periodsFor(
      periods,
      date,
      overrides.filter((row) => row.serviceDate === date),
      {
        isHoliday:
          head.timeZone === 'Asia/Tokyo' && japaneseHolidayName(date) !== null,
        rule: head.settings.holidayRule,
      },
    );
  return {
    periods,
    openOn,
    isClosedOn: (date) => periods.length > 0 && openOn(date).length === 0,
  };
}
