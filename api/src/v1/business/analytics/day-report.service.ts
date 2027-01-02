import { Injectable } from '@nestjs/common';
import type {
  DayReport,
  DayReportInput,
  Groups,
} from '@shared/contracts/analytics';
import type { Span } from '@shared/domain/analytics';
import { addDays } from '@shared/domain/serviceDate';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  badRequest,
  BusinessTransaction,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import { LedgerRepository } from '../../../core/ledger';
import {
  BOOKED,
  DECLINED_FULL,
  declinedIn,
  hourSql,
  inSpan,
  IS_VISITED,
  minuteSql,
} from './report-queries';
import { MovedSeats } from './moved-seats.service';
import { ReservationFactsService, sum } from './reservation-facts.service';
import {
  entryHours,
  readCalendar,
  type StoreCalendar,
} from './store-calendar';
import { dateSql, readStoreDay, type StoreDay, VISITED } from './store-day';

const { sql } = Prisma;
/** 前後の営業日を探す範囲。これより長い休みの店舗では、暦のとなりの日へ動く */
const MAX_CLOSED_DAYS = 45;
/** «多い人数の予約» とする人数。席の組み合わせと仕込みの準備が要る */
const LARGE_PARTY = 5;
const DAYS_BEFORE = { previous: 7, last_year: 364 } as const;

/** #2194 日報。1 営業日の結果を 1 枚にまとめる。来店・予約・お断りの数値は «予約の分析» と同じ部品から読む */
@Injectable()
export class DayReportService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerRepository,
    private readonly facts: ReservationFactsService,
    private readonly movedSeats: MovedSeats,
  ) {}

  async read(
    store: StoreContext,
    { date: wanted, compare }: DayReportInput,
  ): Promise<DayReport> {
    const { db } = this.transaction;
    const { storeId } = store;
    const generatedMs = Date.now();
    const day = await readStoreDay(db, store, generatedMs);
    const date = wanted ?? (await this.latestDay(db, storeId, day.today));
    if (date > day.today) {
      throw badRequest('VALIDATION_ERROR', 'the day has not come yet');
    }
    const compareDate =
      compare === 'none' ? null : addDays(date, -DAYS_BEFORE[compare]);
    const [facts, calendar, courses, [unsettled], notes, others, moved] = await Promise.all([
      this.facts.read(store, {
        span: { from: date, to: date },
        compare: compareDate ? { from: compareDate, to: compareDate } : null,
      }),
      readCalendar(db, this.ledger, storeId, [
        {
          from: addDays(date, -MAX_CLOSED_DAYS),
          to: addDays(date, MAX_CLOSED_DAYS),
        },
      ]),
      this.courses(db, storeId, date),
      db.$queryRaw<Groups[]>`
        SELECT count(*)::int AS groups, COALESCE(sum(res.party_size), 0)::int AS people
        FROM booking.reservations res
        WHERE ${inSpan(storeId, { from: date, to: date })} AND ${BOOKED}
          AND res.status = 'confirmed' AND res.start_at <= now()`,
      this.notes(db, storeId, date),
      this.declinedForOthers(db, storeId, date),
      this.movedSeats.read(storeId, { from: date, to: date }),
    ]);
    const nextOpen = openDate(calendar, date, 1);
    const { breakdowns, series } = facts;
    const { current: refused } = facts.declined;
    return {
      date,
      today: day.today,
      isOver: date < day.today,
      facts: series.days[0],
      compareDate,
      previous: series.previous?.[0] ?? null,
      currency: facts.currency,
      previousOpenDate: openDate(calendar, date, -1),
      nextOpenDate: nextOpen <= day.today ? nextOpen : null,
      hours: breakdowns.hour,
      channels: breakdowns.source,
      guests: breakdowns.guest,
      stay: facts.stay,
      courses,
      declined: {
        groups: sum(refused, 'groups'),
        people: sum(refused, 'people'),
        recovered: sum(refused, 'recovered'),
        others,
      },
      moved: {
        groups: sum(moved, 'groups'),
        people: sum(moved, 'people'),
        confirmed: sum(moved, 'confirmed'),
      },
      unsettled,
      next: await this.next(db, storeId, day, calendar, {
        from: addDays(date, 1),
        to: nextOpen,
      }),
      notes,
      generatedMs,
      hidden: store.permissions.has('analytics:read_sales') ? [] : ['sales'],
    };
  }

  /** 日付の指定が無いとき。営業中は今日、開店の前は、来店の記録がある直近の営業日を開く */
  private async latestDay(
    db: Tx,
    storeId: string,
    today: string,
  ): Promise<string> {
    const [row] = await db.$queryRaw<{ date: string | null }[]>`
      SELECT max(res.service_date)::text AS date FROM booking.reservations res
      WHERE res.store_id = ${storeId}::uuid AND res.service_date <= ${dateSql(today)} AND ${IS_VISITED}`;
    return row.date ?? today;
  }

  /**
   * 翌営業日の予約。休業日を飛ばした、次に営業する日を見る。
   * 営業日の設定を変えずに休業日の予約を受けた店舗では、予約のある日を先に出す（見落とすと当日まで気づかない）。
   */
  private async next(
    db: Tx,
    storeId: string,
    day: StoreDay,
    calendar: StoreCalendar,
    span: Span,
  ): Promise<DayReport['next']> {
    const rows = await db.$queryRaw<
      (Groups & {
        date: string;
        hour: number;
        firstMinute: number;
        largeGroups: number;
        newGuestGroups: number;
      })[]
    >`
      WITH picked AS (
        SELECT res.service_date::text AS date, ${hourSql(day)} AS hour, ${minuteSql(day)} AS minute, res.party_size,
          gue.id IS NOT NULL AND gue.imported_visit_count = 0 AND NOT EXISTS (
            SELECT 1 FROM booking.reservations old JOIN booking.guests own ON own.id = old.guest_id
            WHERE old.store_id = res.store_id AND old.status IN ${VISITED}
              AND COALESCE(own.merged_into_id, own.id) = COALESCE(gue.merged_into_id, gue.id)
          ) AS is_new
        FROM booking.reservations res LEFT JOIN booking.guests gue ON gue.id = res.guest_id
        WHERE ${inSpan(storeId, span)} AND ${BOOKED} AND res.status = 'confirmed'
      )
      SELECT date, hour, count(*)::int AS groups, sum(party_size)::int AS people, min(minute)::int AS "firstMinute",
        (count(*) FILTER (WHERE party_size >= ${LARGE_PARTY}::int))::int AS "largeGroups",
        (count(*) FILTER (WHERE is_new))::int AS "newGuestGroups"
      FROM picked GROUP BY 1, 2 ORDER BY 1, 2`;
    const date = rows[0]?.date ?? span.to;
    const hours = rows.filter((row) => row.date === date);
    return {
      date,
      groups: sum(hours, 'groups'),
      people: sum(hours, 'people'),
      largeGroups: sum(hours, 'largeGroups'),
      newGuestGroups: sum(hours, 'newGuestGroups'),
      firstMinute: hours[0]?.firstMinute ?? null,
      // 予約の無い営業時間も 0 名として並べる。昼と夜の間の、営業しない時間は出さない
      hours: [
        ...new Set([
          ...entryHours(calendar.openOn(date)),
          ...hours.map(({ hour }) => hour),
        ]),
      ]
        .sort((a, b) => a - b)
        .map((hour) => {
          const row = hours.find((item) => item.hour === hour);
          return { hour, groups: row?.groups ?? 0, people: row?.people ?? 0 };
        }),
    };
  }

  /** 満席のほかの理由（営業時間外・人数の範囲外など）で断った組 */
  private async declinedForOthers(
    db: Tx,
    storeId: string,
    date: string,
  ): Promise<number> {
    const [row] = await db.$queryRaw<{ groups: number }[]>`
      SELECT count(*)::int AS groups FROM booking.declined_requests dec
      WHERE ${declinedIn(storeId, { from: date, to: date })} AND NOT ${DECLINED_FULL}`;
    return row.groups;
  }

  private courses(db: Tx, storeId: string, date: string) {
    return db.$queryRaw<DayReport['courses'][number][]>`
      SELECT crs.name, sum(crs.quantity)::int AS quantity, count(DISTINCT res.id)::int AS groups
      FROM booking.reservations res
      JOIN booking.reservation_courses crs ON crs.reservation_id = res.id
      WHERE ${inSpan(storeId, { from: date, to: date })} AND ${BOOKED} AND ${IS_VISITED}
      GROUP BY crs.name ORDER BY quantity DESC, crs.name`;
  }

  /** 連絡事項の画面（booking/handover-notes）と同じ範囲。何日も出し続けるものも入る */
  private notes(db: Tx, storeId: string, date: string) {
    return db.$queryRaw<DayReport['notes'][number][]>`
      SELECT nts.id, nts.body, nts.author_name AS "authorName",
        (extract(epoch FROM nts.created_at) * 1000)::double precision AS "createdMs"
      FROM booking.handover_notes nts
      WHERE nts.store_id = ${storeId}::uuid
        AND (nts.service_date = ${dateSql(date)}
          OR ${dateSql(date)} BETWEEN nts.service_date AND nts.show_until)
      ORDER BY nts.is_pinned DESC, nts.created_at DESC, nts.id LIMIT 30`;
  }
}

/** となりの営業日 */
function openDate(calendar: StoreCalendar, from: string, step: 1 | -1): string {
  for (let days = 1; days <= MAX_CLOSED_DAYS; days++) {
    const date = addDays(from, days * step);
    if (!calendar.isClosedOn(date)) return date;
  }
  return addDays(from, step);
}
