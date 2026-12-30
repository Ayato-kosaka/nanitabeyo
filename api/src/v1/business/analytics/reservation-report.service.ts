import { Injectable } from '@nestjs/common';
import type {
  AnalyticsPeriodInput,
  Groups,
  LeadTime,
  ReservationReport,
  ReservationTotals,
  SlotCount,
} from '@shared/contracts/analytics';
import { isRecorded, type Span, spanBefore } from '@shared/domain/analytics';
import {
  type CalendarOverride,
  periodsFor,
  type ServicePeriod,
} from '@shared/domain/availability';
import { japaneseHolidayName } from '@shared/domain/holidays';
import type { LedgerReasonCode } from '@shared/domain/ledger/reasons';
import { addDays, dayOfWeek } from '@shared/domain/serviceDate';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  BusinessTransaction,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import { LedgerRepository } from '../../../core/ledger';
import { COLUMNS, selectList } from '../../../core/ledger/ledger-columns';
import { IS_RECOVERED } from '../../guest-booking/declined-requests';
import {
  BOOKED,
  DECLINED_FULL,
  declinedIn,
  groupsOf,
  hourSql,
  inSpan,
  IS_NO_SHOW_BASE,
  IS_VISITED,
  recordedFrom,
  salesIn,
} from './report-queries';
import {
  dateSql,
  readStoreDay,
  serviceDateSql,
  type StoreDay,
} from './store-day';

const { sql } = Prisma;
const count = (condition: Prisma.Sql) =>
  sql`(count(*) FILTER (WHERE ${condition}))::int`;
const people = (condition: Prisma.Sql) =>
  sql`COALESCE(sum(res.party_size) FILTER (WHERE ${condition}), 0)::int`;
const IS_CANCELLED = sql`res.status = 'cancelled'`;
const IS_NO_SHOW = sql`res.status = 'no_show'`;
/** 取り消しと無断キャンセルを除いたもの */
const IS_KEPT = sql`res.status NOT IN ('cancelled', 'no_show')`;
type SeatingCount = 'declined' | 'moved' | 'movedPeople' | 'confirmed';
type SeatingDay = { date: string } & Record<SeatingCount, number>;
/** これより大きい人数はまとめて数える */
const MAX_PARTY_SIZE = 8;

/** #2194 予約の分析。台帳の表をその場で数える（1 店舗・最大 1 年なので、別に集計しておくほどの量が無い） */
@Injectable()
export class ReservationReportService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerRepository,
  ) {}

  async read(
    store: StoreContext,
    { from, to }: AnalyticsPeriodInput,
  ): Promise<ReservationReport> {
    const { db } = this.transaction;
    const { storeId } = store;
    const span = { from, to };
    const before = spanBefore(span);
    const day = await readStoreDay(db, store);
    const canSeeSales = store.permissions.has('analytics:read_sales');
    const rows = sql`FROM booking.reservations res WHERE ${inSpan(storeId, span)} AND ${BOOKED}`;
    const hour = hourSql(day);

    const [since, totals, previous, channels, slots, sizes, leads, guests] =
      await Promise.all([
        recordedFrom(db, storeId),
        this.totals(db, storeId, span),
        this.totals(db, storeId, before),
        db.$queryRaw<ReservationReport['channels'][number][]>`
          SELECT res.source, count(*)::int AS groups, sum(res.party_size)::int AS people,
            ${count(IS_CANCELLED)} AS cancelled, ${count(IS_NO_SHOW)} AS "noShow"
          ${rows} GROUP BY res.source ORDER BY groups DESC, res.source`,
        db.$queryRaw<SlotCount[]>`
          SELECT extract(dow FROM res.service_date)::int AS "dayOfWeek", ${hour} AS hour,
            count(*)::int AS groups, sum(res.party_size)::int AS people
          ${rows} AND ${IS_KEPT} GROUP BY 1, 2 ORDER BY 1, 2`,
        db.$queryRaw<{ size: number; groups: number }[]>`
          SELECT LEAST(res.party_size, ${MAX_PARTY_SIZE}::int) AS size, count(*)::int AS groups
          ${rows} AND ${IS_KEPT} GROUP BY 1 ORDER BY 1`,
        this.leadTimes(db, rows, day),
        this.guests(db, storeId, span),
      ]);
    const [stay, declined, days, seats, sales] = await Promise.all([
      this.stay(db, storeId, span),
      this.declined(db, storeId, span),
      this.seatingDays(db, storeId, { from: before.from, to }),
      this.seats(db, storeId, span, day),
      canSeeSales ? salesIn(db, storeId, span) : null,
    ]);
    const seatingDays = days.filter((row) => row.date >= from);
    const sumOf = (rows: readonly SeatingDay[], key: SeatingCount) =>
      rows.reduce((sum, row) => sum + row[key], 0);
    const previousOf = (key: SeatingCount) =>
      isRecorded(before, since)
        ? sumOf(days, key) - sumOf(seatingDays, key)
        : null;
    return {
      from,
      to,
      recordedFrom: since,
      totals,
      previous: isRecorded(before, since) ? previous : null,
      channels,
      slots,
      partySizes: sizes,
      leadTimes: leads,
      guests,
      stay,
      declined: { ...declined, previousGroups: previousOf('declined') },
      moved: {
        groups: sumOf(seatingDays, 'moved'),
        people: sumOf(seatingDays, 'movedPeople'),
        confirmed: sumOf(seatingDays, 'confirmed'),
        previousGroups: previousOf('moved'),
      },
      seatingDays: seatingDays.map((row) => ({
        date: row.date,
        declined: row.declined,
        moved: row.moved,
      })),
      ...seats,
      sales,
      hidden: canSeeSales ? [] : ['sales'],
    };
  }

  private async totals(
    db: Tx,
    storeId: string,
    span: Span,
  ): Promise<ReservationTotals> {
    const [row] = await db.$queryRaw<
      {
        booked: number;
        bookedPeople: number;
        visited: number;
        visitedPeople: number;
        cancelled: number;
        noShow: number;
        noShowBase: number;
      }[]
    >`
      SELECT count(*)::int AS booked, ${people(sql`true`)} AS "bookedPeople",
        ${count(IS_VISITED)} AS visited, ${people(IS_VISITED)} AS "visitedPeople",
        ${count(IS_CANCELLED)} AS cancelled, ${count(IS_NO_SHOW)} AS "noShow", ${count(IS_NO_SHOW_BASE)} AS "noShowBase"
      FROM booking.reservations res WHERE ${inSpan(storeId, span)} AND ${BOOKED}`;
    const { cancelled, noShow, noShowBase } = row;
    return {
      booked: { groups: row.booked, people: row.bookedPeople },
      visited: { groups: row.visited, people: row.visitedPeople },
      cancelled,
      noShow,
      noShowBase,
    };
  }

  /** 予約した日から来店日まで。取り込んだ予約は «取り込んだ時刻» しか分からないので数えない */
  private leadTimes(db: Tx, rows: Prisma.Sql, day: StoreDay) {
    const days = sql`(res.service_date - ${serviceDateSql(day, sql`res.created_at`)})`;
    return db.$queryRaw<{ lead: LeadTime; groups: number }[]>`
      SELECT CASE WHEN ${days} <= 0 THEN 'same_day' WHEN ${days} <= 3 THEN 'one_to_three' WHEN ${days} <= 7 THEN 'four_to_seven'
          WHEN ${days} <= 30 THEN 'eight_to_thirty' ELSE 'over_thirty' END AS lead, count(*)::int AS groups
      ${rows} AND res.source NOT IN ('walk_in', 'import') GROUP BY 1 ORDER BY min(${days})`;
  }

  /** 初めての来店か。まとめた顧客は 1 人とみなし、前の台帳から引き継いだ来店の回数も «来たことがある» に入れる */
  private async guests(db: Tx, storeId: string, span: Span) {
    const [row] = await db.$queryRaw<
      { first: number; repeat: number; unknown: number }[]
    >`
      WITH came AS (
        SELECT COALESCE(gue.merged_into_id, gue.id) AS person, min(old.start_at) AS first_at,
          bool_or(gue.imported_visit_count > 0) AS is_known
        FROM booking.reservations old JOIN booking.guests gue ON gue.id = old.guest_id
        WHERE old.store_id = ${storeId}::uuid AND old.status IN ('seated', 'paid', 'left') GROUP BY 1
      ), visit AS (
        SELECT came.person, came.first_at = res.start_at AND NOT came.is_known AS is_first
        FROM booking.reservations res LEFT JOIN booking.guests gue ON gue.id = res.guest_id
        LEFT JOIN came ON came.person = COALESCE(gue.merged_into_id, gue.id)
        WHERE ${inSpan(storeId, span)} AND ${IS_VISITED}
      )
      SELECT (count(*) FILTER (WHERE is_first))::int AS first, (count(*) FILTER (WHERE NOT is_first))::int AS repeat,
        (count(*) FILTER (WHERE person IS NULL))::int AS unknown
      FROM visit`;
    return row;
  }

  /** 退店まで記録した組の滞在。押し忘れ（12 時間を超えるもの）と、押し間違い（5 分に満たないもの）は入れない */
  private async stay(db: Tx, storeId: string, span: Span) {
    const [row] = await db.$queryRaw<
      { averageMinutes: number | null; groups: number }[]
    >`
      SELECT round(avg(extract(epoch FROM res.left_at - res.seated_at) / 60))::int AS "averageMinutes", count(*)::int AS groups
      FROM booking.reservations res
      WHERE ${inSpan(storeId, span)} AND res.status = 'left'
        AND res.left_at - res.seated_at BETWEEN interval '5 minutes' AND interval '12 hours'`;
    return row.averageMinutes === null
      ? null
      : { averageMinutes: row.averageMinutes, groups: row.groups };
  }

  private async declined(db: Tx, storeId: string, span: Span) {
    const rows = sql`FROM booking.declined_requests dec WHERE ${declinedIn(storeId, span)} AND ${DECLINED_FULL}`;
    const [[total], reasons, slots] = await Promise.all([
      db.$queryRaw<(Groups & { recovered: number })[]>`
        SELECT count(*)::int AS groups, COALESCE(sum(dec.party_size), 0)::int AS people,
          ${count(IS_RECOVERED)} AS recovered ${rows}`,
      db.$queryRaw<{ reason: LedgerReasonCode; groups: number }[]>`
        SELECT dec.reason, count(*)::int AS groups ${rows} GROUP BY dec.reason ORDER BY groups DESC, dec.reason`,
      db.$queryRaw<SlotCount[]>`
        SELECT extract(dow FROM dec.service_date)::int AS "dayOfWeek", (dec.start_minute / 60)::int AS hour,
          count(*)::int AS groups, sum(dec.party_size)::int AS people
        ${rows} AND dec.start_minute IS NOT NULL GROUP BY 1, 2 ORDER BY 1, 2`,
    ]);
    return { ...groupsOf(total), recovered: total.recovered, reasons, slots };
  }

  /**
   * #2303 日ごとの、満席で断った組と、ほかの予約の席を移して受けた組。
   *
   * 【設計】席を移して受けた予約は、予約の変更の履歴から数える。予約を受けた操作（その予約の最初の履歴と同じ
   * batch_id）の中で、ほかの予約の卓が変わっていれば 1 組とする。配席の実行の記録（assignment_runs）には、
   * 予約を受けずに席だけを整えたものも入るので使わない。予約を受ける前に手で席を移したものは、別の操作なので入らない
   */
  private seatingDays(db: Tx, storeId: string, span: Span) {
    return db.$queryRaw<SeatingDay[]>`
      WITH declined AS (
        SELECT dec.service_date AS day, count(*)::int AS groups
        FROM booking.declined_requests dec
        WHERE ${declinedIn(storeId, span)} AND ${DECLINED_FULL} GROUP BY 1
      ), accepted AS (
        SELECT res.service_date AS day, res.party_size AS people, bool_or(mov.actor_kind <> 'auto_assign') AS is_confirmed
        FROM booking.reservations res
        CROSS JOIN LATERAL (
          SELECT evt.batch_id FROM booking.reservation_events evt
          WHERE evt.reservation_id = res.id ORDER BY evt.id LIMIT 1
        ) made
        JOIN booking.reservation_events mov ON mov.store_id = res.store_id AND mov.batch_id = made.batch_id
          AND mov.kind = 'table_moved' AND mov.reservation_id <> res.id
        WHERE ${inSpan(storeId, span)} AND ${BOOKED} GROUP BY res.id
      ), moved AS (
        SELECT day, count(*)::int AS groups, sum(people)::int AS people,
          (count(*) FILTER (WHERE is_confirmed))::int AS confirmed
        FROM accepted GROUP BY 1
      )
      SELECT cal.day::date::text AS date, COALESCE(declined.groups, 0) AS declined, COALESCE(moved.groups, 0) AS moved,
        COALESCE(moved.people, 0) AS "movedPeople", COALESCE(moved.confirmed, 0) AS confirmed
      FROM generate_series(${dateSql(span.from)}, ${dateSql(span.to)}, interval '1 day') AS cal(day)
      LEFT JOIN declined ON declined.day = cal.day::date
      LEFT JOIN moved ON moved.day = cal.day::date
      ORDER BY 1`;
  }

  /**
   * 営業した日の数と、席の埋まり。
   * 営業時間と席の数は «いまの設定» で数える。過ぎた日の設定は残していないので、
   * 席を増やした店舗では、それより前の埋まりが少し低く出る。
   */
  private async seats(db: Tx, storeId: string, span: Span, day: StoreDay) {
    // 今日は営業の途中なので、席の埋まりには昨日までを使う
    const last = span.to < day.today ? span.to : addDays(day.today, -1);
    const store = sql`${storeId}::uuid`;
    const [head, periods, overrides, [{ seats }], used] = await Promise.all([
      this.ledger.readHead(db, storeId),
      db.$queryRaw<ServicePeriod[]>`
        SELECT ${selectList(COLUMNS.periods, 'per')} FROM booking.service_periods per
        WHERE per.store_id = ${store} AND per.is_active ORDER BY per.sort_order, per.start_minute`,
      db.$queryRaw<(CalendarOverride & { serviceDate: string })[]>`
        SELECT ovr.service_date::text AS "serviceDate", ${selectList(COLUMNS.overrides, 'ovr')}
        FROM booking.calendar_overrides ovr
        WHERE ovr.store_id = ${store} AND ovr.seat_type_id IS NULL
          AND ovr.service_date BETWEEN ${dateSql(span.from)} AND ${dateSql(span.to)}`,
      db.$queryRaw<{ seats: number }[]>`
        SELECT COALESCE(sum(tab.max_party), 0)::int AS seats FROM booking.tables tab
        WHERE tab.store_id = ${store} AND tab.is_active`,
      db.$queryRaw<{ dayOfWeek: number; minutes: number }[]>`
        SELECT extract(dow FROM res.service_date)::int AS "dayOfWeek",
          round(sum(res.party_size * extract(epoch FROM
            LEAST(COALESCE(res.left_at, res.end_at), COALESCE(res.seated_at, res.start_at) + interval '12 hours')
            - COALESCE(res.seated_at, res.start_at)) / 60))::double precision AS minutes
        FROM booking.reservations res
        WHERE ${inSpan(storeId, { from: span.from, to: last })} AND ${IS_VISITED} GROUP BY 1`,
    ]);
    const openDays = Array<number>(7).fill(0);
    const openMinutes = Array<number>(7).fill(0);
    for (let date = span.from; date <= span.to; date = addDays(date, 1)) {
      const open = periodsFor(
        periods,
        date,
        overrides.filter((row) => row.serviceDate === date),
        {
          isHoliday:
            head.timeZone === 'Asia/Tokyo' &&
            japaneseHolidayName(date) !== null,
          rule: head.settings.holidayRule,
        },
      );
      if (open.length === 0) continue;
      const weekday = dayOfWeek(date);
      openDays[weekday] += 1;
      if (date > last) continue;
      openMinutes[weekday] += open.reduce(
        (total, period) => total + period.endMinute - period.startMinute,
        0,
      );
    }
    return {
      openDays,
      occupancy: openMinutes.map((minutes, weekday) => ({
        dayOfWeek: weekday,
        usedSeatMinutes:
          used.find((row) => row.dayOfWeek === weekday)?.minutes ?? 0,
        openSeatMinutes: minutes * seats,
      })),
    };
  }
}
