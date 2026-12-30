import { Injectable } from '@nestjs/common';
import type { DayReport, Groups } from '@shared/contracts/analytics';
import { isRecorded, type Span } from '@shared/domain/analytics';
import { addDays } from '@shared/domain/serviceDate';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  badRequest,
  BusinessTransaction,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import {
  BOOKED,
  DECLINED_FULL,
  declinedIn,
  groupsOf,
  hourSql,
  inSpan,
  IS_VISITED,
  salesIn,
} from './report-queries';
import { ReservationReportService } from './reservation-report.service';
import { dateSql, readStoreDay, type StoreDay } from './store-day';

const { sql } = Prisma;

/**
 * #2194 日報。1 営業日の結果を 1 枚にまとめる。
 *
 * 【設計】組数・経路・無断キャンセル・売上は «予約の分析» と同じ service から読む。日報だけ別に数えると、
 * 条件を直したときに片方だけが変わり、同じ日の数値が画面によって食い違う。
 */
@Injectable()
export class DayReportService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly bookings: ReservationReportService,
  ) {}

  async read(store: StoreContext, wanted?: string): Promise<DayReport> {
    const { db } = this.transaction;
    const { storeId } = store;
    const day = await readStoreDay(db, store);
    const date = wanted ?? day.today;
    if (date > day.today) {
      throw badRequest('VALIDATION_ERROR', 'the day has not come yet');
    }
    const span = { from: date, to: date };
    const canSeeSales = store.permissions.has('analytics:read_sales');
    const before = addDays(date, -7);
    const next = addDays(date, 1);
    const [
      report,
      hours,
      courses,
      unsettled,
      upcoming,
      notes,
      others,
      lastWeek,
    ] = await Promise.all([
      this.bookings.read(store, span),
      this.hours(db, storeId, date, day),
      this.courses(db, storeId, date),
      this.count(
        db,
        storeId,
        date,
        sql`res.status = 'confirmed' AND res.start_at <= now()`,
      ),
      this.count(db, storeId, next, sql`res.status = 'confirmed'`),
      this.notes(db, storeId, date),
      this.declinedForOthers(db, storeId, span),
      Promise.all([
        this.count(db, storeId, before, IS_VISITED),
        canSeeSales ? salesIn(db, storeId, { from: before, to: before }) : null,
      ]),
    ]);
    const { totals, declined, moved, recordedFrom } = report;
    return {
      date,
      today: day.today,
      isOver: date < day.today,
      totals,
      lastWeek: isRecorded({ from: before, to: before }, recordedFrom)
        ? { date: before, visited: lastWeek[0], sales: lastWeek[1] }
        : null,
      hours,
      channels: report.channels,
      guests: report.guests,
      stay: report.stay,
      courses,
      declined: {
        ...groupsOf(declined),
        recovered: declined.recovered,
        others,
      },
      moved: { ...groupsOf(moved), confirmed: moved.confirmed },
      unsettled,
      next: { date: next, ...upcoming },
      notes,
      sales: report.sales,
      hidden: report.hidden,
    };
  }

  private async count(
    db: Tx,
    storeId: string,
    date: string,
    condition: Prisma.Sql,
  ): Promise<Groups> {
    const [row] = await db.$queryRaw<Groups[]>`
      SELECT count(*)::int AS groups, COALESCE(sum(res.party_size), 0)::int AS people
      FROM booking.reservations res
      WHERE ${inSpan(storeId, { from: date, to: date })} AND ${BOOKED} AND ${condition}`;
    return row;
  }

  /** 営業時間外など、満席に数えない理由で断った組。日報の件数に入らないことを、記録した人に示す（#2303） */
  private async declinedForOthers(
    db: Tx,
    storeId: string,
    span: Span,
  ): Promise<number> {
    const [row] = await db.$queryRaw<{ groups: number }[]>`
      SELECT count(*)::int AS groups FROM booking.declined_requests dec
      WHERE ${declinedIn(storeId, span)} AND NOT ${DECLINED_FULL}`;
    return row.groups;
  }

  private hours(db: Tx, storeId: string, date: string, day: StoreDay) {
    return db.$queryRaw<DayReport['hours'][number][]>`
      SELECT ${hourSql(day)} AS hour, count(*)::int AS groups, sum(res.party_size)::int AS people
      FROM booking.reservations res
      WHERE ${inSpan(storeId, { from: date, to: date })} AND ${BOOKED} AND ${IS_VISITED}
      GROUP BY 1 ORDER BY 1`;
  }

  private courses(db: Tx, storeId: string, date: string) {
    return db.$queryRaw<DayReport['courses'][number][]>`
      SELECT crs.name, sum(crs.quantity)::int AS quantity, count(DISTINCT res.id)::int AS groups
      FROM booking.reservations res
      JOIN booking.reservation_courses crs ON crs.reservation_id = res.id
      WHERE ${inSpan(storeId, { from: date, to: date })} AND ${BOOKED} AND ${IS_VISITED}
      GROUP BY crs.name ORDER BY quantity DESC, crs.name`;
  }

  /** 申し送りの画面（booking/handover-notes）と同じ範囲。何日も出し続けるものも入る */
  private async notes(db: Tx, storeId: string, date: string) {
    const rows = await db.$queryRaw<DayReport['notes'][number][]>`
      SELECT nts.id, nts.body, nts.author_name AS "authorName"
      FROM booking.handover_notes nts
      WHERE nts.store_id = ${storeId}::uuid
        AND (nts.service_date = ${dateSql(date)}
          OR ${dateSql(date)} BETWEEN nts.service_date AND nts.show_until)
      ORDER BY nts.is_pinned DESC, nts.created_at DESC, nts.id LIMIT 30`;
    return rows;
  }
}
