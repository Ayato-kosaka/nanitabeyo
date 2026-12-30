import { Injectable } from '@nestjs/common';
import type { LedgerCalendar } from '@shared/contracts/ledger';
import type {
  CalendarOverride,
  ServicePeriod,
} from '@shared/domain/availability';
import { japaneseHolidayName } from '@shared/domain/holidays';
import {
  calendarDay,
  type CalendarDay,
  type CalendarSource,
} from '@shared/domain/ledger/calendar';
import {
  OCCUPYING_STATUSES,
  type ReservationStatus,
} from '@shared/domain/reservationStatus';
import { addDays } from '@shared/domain/serviceDate';
import { Prisma } from '../../../../../shared/prisma/client';
import { BusinessTransaction } from '../../../core/business/business-transaction';
import { LedgerRepository } from '../../../core/ledger';
import { COLUMNS, selectList } from '../../../core/ledger/ledger-columns';

type ReservationRow = CalendarSource['reservations'][number] & {
  id: string;
  serviceDate: string;
  status: ReservationStatus;
};
type SeatRow = {
  serviceDate: string;
  tableId: string;
  startMs: number;
  endMs: number;
  partySize: number;
};
type BlockRow = { tableId: string | null; startMs: number; endMs: number };

/** #2194 カレンダー。何十日ぶんもの台帳を開かずに、数えるのに要る列だけを 1 回で読む */
@Injectable()
export class CalendarService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerRepository,
  ) {}

  async read(
    storeId: string,
    from: string,
    to: string,
  ): Promise<LedgerCalendar> {
    const tx = this.transaction.db;
    const store = Prisma.sql`${storeId}::uuid`;
    // 前の日から続いている組と、次の日の朝までかかる «使えない時間» も数に入れる
    const first = Prisma.sql`${addDays(from, -1)}::text::date`;
    const last = Prisma.sql`${addDays(to, 1)}::text::date`;
    const occupying = Prisma.sql`ANY(${[...OCCUPYING_STATUSES]}::text[])`;
    const ms = (column: string) =>
      Prisma.raw(`(extract(epoch FROM ${column}) * 1000)::double precision`);

    const [head, periods, overrides, tables, reservations, seats, blocks] =
      await Promise.all([
        this.ledger.readHead(tx, storeId),
        tx.$queryRaw<ServicePeriod[]>`
        SELECT ${selectList(COLUMNS.periods, 'p')} FROM booking.service_periods p
        WHERE p.store_id = ${store} AND p.is_active ORDER BY p.sort_order, p.start_minute`,
        tx.$queryRaw<(CalendarOverride & { serviceDate: string })[]>`
        SELECT o.service_date::text AS "serviceDate", ${selectList(COLUMNS.overrides, 'o')}
        FROM booking.calendar_overrides o
        WHERE o.store_id = ${store} AND o.seat_type_id IS NULL
          AND o.service_date BETWEEN ${from}::text::date AND ${to}::text::date ORDER BY o.start_minute`,
        tx.$queryRaw<{ id: string; maxParty: number; isShared: boolean }[]>`
        SELECT t.id, t.max_party AS "maxParty", t.is_shared AS "isShared"
        FROM booking.tables t WHERE t.store_id = ${store} AND t.is_active`,
        tx.$queryRaw<ReservationRow[]>`
        SELECT r.id, r.service_date::text AS "serviceDate", r.status, r.party_size AS "partySize",
          r.is_unassigned AS "isUnassigned", r.source = 'walk_in' AS "isWalkIn", ${ms('r.start_at')} AS "startMs"
        FROM booking.reservations r
        WHERE r.store_id = ${store} AND r.service_date BETWEEN ${from}::text::date AND ${to}::text::date
          AND (r.status = ${occupying} OR r.status = 'left')`,
        tx.$queryRaw<SeatRow[]>`
        SELECT r.service_date::text AS "serviceDate", s.table_id AS "tableId", r.party_size AS "partySize",
          ${ms('s.start_at')} AS "startMs", ${ms('s.end_at')} AS "endMs"
        FROM booking.reservations r JOIN booking.reservation_tables s ON s.reservation_id = r.id
        WHERE r.store_id = ${store} AND r.service_date BETWEEN ${first} AND ${last}
          AND r.status = ${occupying}`,
        tx.$queryRaw<BlockRow[]>`
        SELECT b.table_id AS "tableId", ${ms('b.start_at')} AS "startMs", ${ms('b.end_at')} AS "endMs"
        FROM booking.table_blocks b
        WHERE b.store_id = ${store} AND b.end_at > ${first} AND b.start_at < ${last} + 1`,
      ]);

    const byDay = groupBy(reservations, (row) => row.serviceDate);
    const seatsByDay = groupBy(seats, (row) => row.serviceDate);
    const overridesByDay = groupBy(overrides, (row) => row.serviceDate);
    const blocked = blocks.flatMap((block) =>
      (block.tableId === null
        ? tables.map((table) => table.id)
        : [block.tableId]
      ).map((tableId) => ({ ...block, tableId, partySize: null })),
    );
    const days: CalendarDay[] = [];
    for (let date = from; date <= to; date = addDays(date, 1)) {
      const near = [addDays(date, -1), date, addDays(date, 1)];
      days.push(
        calendarDay({
          serviceDate: date,
          timeZone: head.timeZone,
          isHoliday:
            head.timeZone === 'Asia/Tokyo' &&
            japaneseHolidayName(date) !== null,
          holidayRule: head.settings.holidayRule,
          periods,
          overrides: overridesByDay.get(date) ?? [],
          tables,
          reservations: byDay.get(date) ?? [],
          occupied: [
            ...near.flatMap((day) => seatsByDay.get(day) ?? []),
            ...blocked,
          ],
        }),
      );
    }
    return { days };
  }
}

function groupBy<T>(rows: readonly T[], keyOf: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}
