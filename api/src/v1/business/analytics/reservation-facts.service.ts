import { Injectable } from '@nestjs/common';
import {
  type Breakdown,
  BREAKDOWN_KEYS,
  type BreakdownKey,
  type DayFacts,
  type FactSeries,
  type SlotCount,
} from '@shared/contracts/analytics';
import {
  isRecorded,
  type Span,
  type VisitCounts,
} from '@shared/domain/analytics';
import type { LedgerReasonCode } from '@shared/domain/ledger/reasons';
import type { ReservationSource } from '@shared/domain/ledger/types';
import { addDays, dayOfWeek } from '@shared/domain/serviceDate';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  badRequest,
  BusinessTransaction,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import { LedgerRepository } from '../../../core/ledger';
import { IS_RECOVERED } from '../../guest-booking/declined-requests';
import {
  BOOKED,
  DECLINED_FULL,
  hourSql,
  IS_NO_SHOW_BASE,
  IS_VISITED,
  minuteSql,
  recordedFrom,
} from './report-queries';
import {
  entryHours,
  readCalendar,
  type StoreCalendar,
} from './store-calendar';
import {
  dateSql,
  readStoreDay,
  serviceDateSql,
  type StoreDay,
} from './store-day';

const { sql } = Prisma;
/** これより大きい人数はまとめて数える */
const MAX_PARTY_SIZE = 8;

export type FactQuery = {
  span: Span;
  /** 比べる期間。比較しないなら null */
  compare: Span | null;
  source?: ReservationSource;
  /** 営業時間帯の id */
  period?: string;
};
type PeriodGroup = {
  id: string;
  name: string;
  startMinute: number;
  endMinute: number;
  /** 同じ名前の時間帯の id と時刻（平日と土日で時刻が違う «ランチ» など） */
  parts: { id: string; startMinute: number; endMinute: number }[];
};
type FactRow = VisitCounts & {
  isCurrent: boolean;
  /** どの切り口の行か。GROUPING() のビット（0 の列でまとめている） */
  mask: number;
  day: string | null;
  source: string | null;
  weekday: number | null;
  hour: number | null;
  size: number | null;
  lead: string | null;
  guest: string | null;
  used: number;
  /** 会計額の通貨。混ざる店舗では、いちばん多い通貨だけを使う（足し合わせると意味の無い額になる） */
  currency: string | null;
};
type DeclinedRow = {
  isCurrent: boolean;
  date: string;
  hour: number | null;
  reason: LedgerReasonCode;
  groups: number;
  people: number;
  recovered: number;
};
export type ReservationFacts = {
  day: StoreDay;
  recordedFrom: string | null;
  series: FactSeries;
  currency: string | null;
  breakdowns: Record<BreakdownKey, Breakdown[]>;
  /** 来店した組の、曜日 × 時 */
  slots: SlotCount[];
  declined: {
    current: readonly DeclinedRow[];
    previous: readonly DeclinedRow[] | null;
  };
  calendar: StoreCalendar;
  openDays: number[];
  openHours: number[][];
  periods: readonly PeriodGroup[];
  stay: { averageMinutes: number; groups: number } | null;
};

/** GROUPING(day, source, weekday, hour, size, lead, guest) の値 → 切り口 */
const ALL = 0b1111111;
const MASKS = {
  day: ALL ^ 0b1000000,
  source: ALL ^ 0b0100000,
  day_of_week: ALL ^ 0b0010000,
  hour: ALL ^ 0b0001000,
  party_size: ALL ^ 0b0000100,
  lead_time: ALL ^ 0b0000010,
  guest: ALL ^ 0b0000001,
  slot: ALL ^ 0b0011000,
} as const;
const KEY_OF: Record<BreakdownKey, (row: FactRow) => string> = {
  source: (row) => row.source!,
  day_of_week: (row) => String(row.weekday),
  hour: (row) => String(row.hour),
  party_size: (row) => String(row.size),
  lead_time: (row) => row.lead!,
  guest: (row) => row.guest!,
};

const NO_VISITS: VisitCounts = {
  people: 0,
  groups: 0,
  requested: 0,
  cancelled: 0,
  noShow: 0,
  noShowBase: 0,
  sales: 0,
  billedPeople: 0,
};

/**
 * #2242 予約・来店・お断り・客席の稼働を、日別と 6 つの切り口で数える。
 *
 * 【設計】
 * - 週間レポート・予約の分析・日報は、必ずここの値を使う。画面ごとに数えると、条件を直したときに
 *   片方だけが変わり、同じ日の数値が画面によって食い違う。
 * - 日別と内訳を 1 本の問い合わせ（GROUPING SETS）で数える。別々に数えると、読んでいる途中に入った予約の分だけ、
 *   指標の合計と内訳の合計がずれる。
 * - 台帳の表をその場で数える。1 店舗・最大 1 年なので、別に集計しておくほどの量が無い。
 */
@Injectable()
export class ReservationFactsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerRepository,
  ) {}

  async read(store: StoreContext, query: FactQuery): Promise<ReservationFacts> {
    const { db } = this.transaction;
    const { storeId } = store;
    const { span, compare, source } = query;
    const [day, since, calendar, seats] = await Promise.all([
      readStoreDay(db, store),
      recordedFrom(db, storeId),
      readCalendar(db, this.ledger, storeId, compare ? [span, compare] : [span]),
      this.seats(db, storeId),
    ]);
    const periods = groupPeriods(calendar);
    const period = periods.find(({ id }) => id === query.period);
    if (query.period !== undefined && !period) {
      throw badRequest('VALIDATION_ERROR', 'unknown service period');
    }
    const compared = compare && isRecorded(compare, since) ? compare : null;
    const canSeeSales = store.permissions.has('analytics:read_sales');
    const scope: Scope = {
      storeId,
      day,
      canSeeSales,
      spans: spansSql(span, compared),
      booked: Prisma.join(
        [
          sql`true`,
          ...(source ? [sql`res.source = ${source}`] : []),
          ...(period ? [periodSql(day, period, calendar)] : []),
        ],
        ' AND ',
      ),
      declined: Prisma.join(
        [
          sql`true`,
          ...(source ? [sql`dec.source = ${source}`] : []),
          ...(period ? [inPeriodSql(sql`dec.start_minute`, period)] : []),
        ],
        ' AND ',
      ),
    };
    const [rows, declined, stay] = await Promise.all([
      this.facts(db, scope),
      this.declined(db, scope),
      this.stay(db, scope),
    ]);

    // 台帳を使い始める前の日は «0» ではなく «記録なし»。平均と稼働率の分母に入れない
    const isInUse = (date: string) => since !== null && date >= since;
    const partIds = period && new Set(period.parts.map(({ id }) => id));
    const openOn = (date: string) =>
      calendar.openOn(date).filter(({ id }) => !partIds || partIds.has(id));
    const daysOf = (dates: Span, isCurrent: boolean): DayFacts[] => {
      const facts = new Map(
        rows
          .filter(
            (row) => row.isCurrent === isCurrent && row.mask === MASKS.day,
          )
          .map((row) => [row.day!, row]),
      );
      const refused = declined.filter((row) => row.isCurrent === isCurrent);
      return datesIn(dates).map((date) => {
        const row = facts.get(date);
        const turnedAway = sum(
          refused.filter((item) => item.date === date),
          'groups',
        );
        // 今日は営業の途中なので、客席の稼働には昨日までを使う
        const isCounted = date < day.today && isInUse(date);
        const openMinutes = openOn(date).reduce(
          (total, { startMinute, endMinute }) =>
            total + endMinute - startMinute,
          0,
        );
        return {
          date,
          isClosed: calendar.isClosedOn(date) && !row && turnedAway === 0,
          ...countsOf(row, canSeeSales),
          declined: turnedAway,
          usedSeatMinutes: isCounted ? (row?.used ?? 0) : 0,
          openSeatMinutes: isCounted ? openMinutes * seats : 0,
        };
      });
    };

    const openDays = Array<number>(7).fill(0);
    const openHours = Array.from({ length: 7 }, () => new Set<number>());
    for (const date of datesIn(span)) {
      const open = openOn(date);
      if (open.length === 0 || !isInUse(date)) continue;
      const weekday = dayOfWeek(date);
      openDays[weekday] += 1;
      for (const hour of entryHours(open)) openHours[weekday].add(hour);
    }

    return {
      day,
      recordedFrom: since,
      series: {
        days: daysOf(span, true),
        compare,
        previous: compared && daysOf(compared, false),
      },
      currency: rows[0]?.currency ?? null,
      breakdowns: Object.fromEntries(
        BREAKDOWN_KEYS.map((key) => [
          key,
          breakdownOf(rows, key, compared !== null, canSeeSales),
        ]),
      ) as Record<BreakdownKey, Breakdown[]>,
      slots: rows
        .filter(
          (row) => row.isCurrent && row.mask === MASKS.slot && row.groups > 0,
        )
        .map((row) => ({
          dayOfWeek: row.weekday!,
          hour: row.hour!,
          groups: row.groups,
          people: row.people,
        }))
        .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.hour - b.hour),
      declined: {
        current: declined.filter((row) => row.isCurrent),
        previous: compared && declined.filter((row) => !row.isCurrent),
      },
      calendar,
      openDays,
      openHours: openHours.map((hours) => [...hours].sort((a, b) => a - b)),
      periods,
      stay,
    };
  }

  /**
   * 初めての来店か。まとめた顧客は 1 人とみなし、前の台帳から引き継いだ来店の回数も «来たことがある» に入れる。
   * 来店していない予約（キャンセルなど）は、それまでに来店があったかで分ける。
   */
  private facts(db: Tx, scope: Scope): Promise<FactRow[]> {
    const { storeId, day } = scope;
    const waited = sql`(res.service_date - ${serviceDateSql(day, sql`res.created_at`)})`;
    const count = (condition: Prisma.Sql) =>
      sql`(count(*) FILTER (WHERE ${condition}))::int`;
    const IS_BILLED = sql`is_visited AND bill_amount > 0 AND bill_currency = (SELECT code FROM money)`;
    const sales = scope.canSeeSales
      ? sql`COALESCE(sum(bill_amount) FILTER (WHERE ${IS_BILLED}), 0)::double precision AS sales,
          COALESCE(sum(party_size) FILTER (WHERE ${IS_BILLED}), 0)::int AS "billedPeople",
          (SELECT code FROM money) AS currency`
      : sql`NULL::double precision AS sales, NULL::int AS "billedPeople", NULL::text AS currency`;
    return db.$queryRaw<FactRow[]>`
      WITH ${scope.spans}, came AS (
        SELECT COALESCE(gue.merged_into_id, gue.id) AS person, min(old.start_at) AS first_at,
          bool_or(gue.imported_visit_count > 0) AS is_known
        FROM booking.reservations old JOIN booking.guests gue ON gue.id = old.guest_id
        WHERE old.store_id = ${storeId}::uuid AND old.status IN ('seated', 'paid', 'left') GROUP BY 1
      ), picked AS (
        SELECT spn.is_current, res.service_date AS day, res.source,
          extract(dow FROM res.service_date)::int AS weekday, ${hourSql(day)} AS hour,
          LEAST(res.party_size, ${MAX_PARTY_SIZE}::int) AS size,
          CASE WHEN res.source = 'import' THEN 'unknown' WHEN res.source = 'walk_in' OR ${waited} <= 0 THEN 'same_day'
            WHEN ${waited} <= 3 THEN 'one_to_three' WHEN ${waited} <= 7 THEN 'four_to_seven'
            WHEN ${waited} <= 30 THEN 'eight_to_thirty' ELSE 'over_thirty' END AS lead,
          CASE WHEN gue.id IS NULL THEN 'unknown'
            WHEN gue.imported_visit_count > 0 OR came.is_known OR came.first_at < res.start_at THEN 'repeat'
            ELSE 'first' END AS guest,
          res.party_size, res.source <> 'walk_in' AS is_request, ${IS_VISITED} AS is_visited,
          res.status = 'cancelled' AS is_cancelled, res.status = 'no_show' AS is_no_show,
          ${IS_NO_SHOW_BASE} AS is_due, res.bill_amount, res.bill_currency,
          CASE WHEN ${IS_VISITED} THEN res.party_size * GREATEST(0, extract(epoch FROM
            LEAST(COALESCE(res.left_at, res.end_at), COALESCE(res.seated_at, res.start_at) + interval '12 hours')
            - COALESCE(res.seated_at, res.start_at)) / 60) END AS used_minutes
        FROM booking.reservations res
        JOIN spn ON res.service_date BETWEEN spn.first_day AND spn.last_day
        LEFT JOIN booking.guests gue ON gue.id = res.guest_id
        LEFT JOIN came ON came.person = COALESCE(gue.merged_into_id, gue.id)
        WHERE res.store_id = ${storeId}::uuid AND ${BOOKED} AND ${scope.booked}
      ), money AS (
        SELECT bill_currency AS code FROM picked WHERE is_visited AND bill_amount > 0 GROUP BY 1
        ORDER BY count(*) FILTER (WHERE is_current) DESC, count(*) DESC, code LIMIT 1
      )
      SELECT is_current AS "isCurrent", GROUPING(day, source, weekday, hour, size, lead, guest)::int AS mask,
        day::text AS day, source, weekday, hour, size, lead, guest,
        COALESCE(sum(party_size) FILTER (WHERE is_visited), 0)::int AS people, ${count(sql`is_visited`)} AS groups,
        ${count(sql`is_request`)} AS requested, ${count(sql`is_request AND is_cancelled`)} AS cancelled,
        ${count(sql`is_no_show`)} AS "noShow", ${count(sql`is_due`)} AS "noShowBase", ${sales},
        COALESCE(round(sum(used_minutes)), 0)::double precision AS used
      FROM picked
      GROUP BY GROUPING SETS ((is_current, day), (is_current, source), (is_current, weekday), (is_current, hour),
        (is_current, size), (is_current, lead), (is_current, guest), (is_current, weekday, hour))`;
  }

  private declined(db: Tx, scope: Scope): Promise<DeclinedRow[]> {
    return db.$queryRaw<DeclinedRow[]>`
      WITH ${scope.spans}
      SELECT spn.is_current AS "isCurrent", dec.service_date::text AS date, (dec.start_minute / 60)::int AS hour, dec.reason,
        count(*)::int AS groups, sum(dec.party_size)::int AS people, (count(*) FILTER (WHERE ${IS_RECOVERED}))::int AS recovered
      FROM booking.declined_requests dec
      JOIN spn ON dec.service_date BETWEEN spn.first_day AND spn.last_day
      WHERE dec.store_id = ${scope.storeId}::uuid AND ${DECLINED_FULL} AND ${scope.declined}
      GROUP BY 1, 2, 3, 4 ORDER BY 2, 3, 4`;
  }

  /** 退店まで記録した組の滞在。押し忘れ（12 時間を超えるもの）と、押し間違い（5 分に満たないもの）は入れない */
  private async stay(db: Tx, scope: Scope): Promise<ReservationFacts['stay']> {
    const [row] = await db.$queryRaw<
      { averageMinutes: number | null; groups: number }[]
    >`
      WITH ${scope.spans}
      SELECT round(avg(extract(epoch FROM res.left_at - res.seated_at) / 60))::int AS "averageMinutes", count(*)::int AS groups
      FROM booking.reservations res
      JOIN spn ON spn.is_current AND res.service_date BETWEEN spn.first_day AND spn.last_day
      WHERE res.store_id = ${scope.storeId}::uuid AND ${BOOKED} AND ${scope.booked} AND res.status = 'left'
        AND res.left_at - res.seated_at BETWEEN interval '5 minutes' AND interval '12 hours'`;
    return row.averageMinutes === null
      ? null
      : { averageMinutes: row.averageMinutes, groups: row.groups };
  }

  /** 席の数は «いまの設定» で数える。席を増やした店舗では、それより前の稼働率が少し低く出る */
  private async seats(db: Tx, storeId: string): Promise<number> {
    const { _sum } = await db.tables.aggregate({
      where: { store_id: storeId, is_active: true },
      _sum: { max_party: true },
    });
    return _sum.max_party ?? 0;
  }
}

type Scope = {
  storeId: string;
  day: StoreDay;
  canSeeSales: boolean;
  /** 当期間と、比べる期間の行。前年との比較では 2 つの期間が重なることがあるので、行を 2 本にして数える */
  spans: Prisma.Sql;
  booked: Prisma.Sql;
  declined: Prisma.Sql;
};

const spansSql = (span: Span, compared: Span | null) => {
  const row = (isCurrent: boolean, { from, to }: Span) =>
    sql`(${isCurrent}::boolean, ${dateSql(from)}, ${dateSql(to)})`;
  return sql`spn (is_current, first_day, last_day) AS (VALUES ${Prisma.join([
    row(true, span),
    ...(compared ? [row(false, compared)] : []),
  ])})`;
};

/** 時刻が、同じ名前の営業時間帯のどれかに入る */
const inPeriodSql = (minute: Prisma.Sql, { parts }: PeriodGroup) =>
  sql`(${Prisma.join(
    parts.map(
      (part) =>
        sql`(${minute} >= ${part.startMinute}::int AND ${minute} < ${part.endMinute}::int)`,
    ),
    ' OR ',
  )})`;
/** 予約が持つ時間帯で絞り込む。時間帯を作り直した店舗と飛び込みの記録には残っていないので、そのときは時刻で決める */
const periodSql = (
  day: StoreDay,
  period: PeriodGroup,
  { periods }: StoreCalendar,
) => {
  const ids = (rows: readonly { id: string }[]) =>
    sql`ANY(${rows.map(({ id }) => id)}::uuid[])`;
  return sql`(res.service_period_id = ${ids(period.parts)}
    OR ((res.service_period_id = ${ids(periods)}) IS NOT TRUE AND ${inPeriodSql(minuteSql(day), period)}))`;
};

/** 絞り込みの選択肢。平日と土日で時刻の違う «ランチ» は、1 つにまとめる */
function groupPeriods({ periods }: StoreCalendar): PeriodGroup[] {
  const groups = new Map<string, PeriodGroup>();
  for (const { id, name, startMinute, endMinute } of periods) {
    const part = { id, startMinute, endMinute };
    const group = groups.get(name);
    if (!group) {
      groups.set(name, { id, name, startMinute, endMinute, parts: [part] });
      continue;
    }
    group.parts.push(part);
    group.startMinute = Math.min(group.startMinute, startMinute);
    group.endMinute = Math.max(group.endMinute, endMinute);
  }
  return [...groups.values()].sort((a, b) => a.startMinute - b.startMinute);
}

function countsOf(row: FactRow | undefined, canSeeSales: boolean): VisitCounts {
  if (!row) {
    return canSeeSales
      ? NO_VISITS
      : { ...NO_VISITS, sales: null, billedPeople: null };
  }
  const { people, groups, requested, cancelled } = row;
  const { noShow, noShowBase, sales, billedPeople } = row;
  return {
    people,
    groups,
    requested,
    cancelled,
    noShow,
    noShowBase,
    sales,
    billedPeople,
  };
}

function breakdownOf(
  rows: readonly FactRow[],
  key: BreakdownKey,
  hasPrevious: boolean,
  canSeeSales: boolean,
): Breakdown[] {
  const found = { current: new Map(), previous: new Map() } as Record<
    'current' | 'previous',
    Map<string, FactRow>
  >;
  for (const row of rows) {
    if (row.mask !== MASKS[key]) continue;
    found[row.isCurrent ? 'current' : 'previous'].set(KEY_OF[key](row), row);
  }
  const keys = [
    ...new Set([...found.current.keys(), ...found.previous.keys()]),
  ].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  return keys.map((value) => ({
    key: value,
    current: countsOf(found.current.get(value), canSeeSales),
    previous: hasPrevious
      ? countsOf(found.previous.get(value), canSeeSales)
      : null,
  }));
}

export function datesIn({ from, to }: Span): string[] {
  const dates: string[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date);
  return dates;
}

export const sum = <K extends string>(
  rows: readonly Readonly<Record<K, number>>[],
  key: K,
): number => rows.reduce((total, row) => total + row[key], 0);
