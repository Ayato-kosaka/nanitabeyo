import { Injectable } from '@nestjs/common';
import type { Groups, WeekReport } from '@shared/contracts/analytics';
import {
  chooseWeekAction,
  isRecorded,
  type Span,
  spanBefore,
  spanLastYear,
  WEEK_DAYS,
  weekEnding,
} from '@shared/domain/analytics';
import { addDays, dayOfWeek } from '@shared/domain/serviceDate';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  badRequest,
  BusinessTransaction,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import { LISTED_MENU_ITEM_OF_DM } from '../../dish-media/store-media';
import { IS_RECOVERED } from '../../guest-booking/declined-requests';
import {
  BOOKED,
  DECLINED_FULL,
  declinedIn,
  groupsOf,
  inSpan,
  IS_NO_SHOW_BASE,
  IS_VISITED,
  recordedFrom,
  salesIn,
} from './report-queries';
import { MetricsRollup } from './metrics-rollup.service';
import { dateSql, readStoreDay, type StoreDay } from './store-day';

const { sql } = Prisma;
/** «いつもの数» を出すのに使う週の数 */
const USUAL_WEEKS = 4;

type DayCount = Groups & { date: string };

/** #2194 直近 7 日のまとめ */
@Injectable()
export class WeekReportService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly metrics: MetricsRollup,
  ) {}

  async read(store: StoreContext, to?: string): Promise<WeekReport> {
    const { db } = this.transaction;
    const nowMs = Date.now();
    const day = await readStoreDay(db, store, nowMs);
    const yesterday = addDays(day.today, -1);
    if (to !== undefined && to > yesterday) {
      throw badRequest('VALIDATION_ERROR', 'the week has not ended yet');
    }
    const span = weekEnding(to ?? yesterday);
    const before = spanBefore(span);
    const lastYear = spanLastYear(span);
    const isLatest = span.to === yesterday;
    const canSeeSales = store.permissions.has('analytics:read_sales');
    await this.metrics.refreshQuietly(store);

    const [since, visited, noShows, declined, discovery, sales, coming] =
      await Promise.all([
        recordedFrom(db, store.storeId),
        this.visits(db, store.storeId, [span, before, lastYear]),
        this.noShows(db, store.storeId, { from: before.from, to: span.to }),
        this.declined(db, store.storeId, { from: before.from, to: span.to }),
        this.discovery(db, store.restaurantId, {
          from: before.from,
          to: span.to,
        }),
        canSeeSales
          ? Promise.all(
              [span, before].map((week) => salesIn(db, store.storeId, week)),
            )
          : null,
        this.coming(db, store.storeId, day, nowMs),
      ]);

    const hasBefore = isRecorded(before, since);
    const total = (week: Span) => {
      const days = visited.filter((row) => isIn(week, row.date));
      return { groups: sum(days, 'groups'), people: sum(days, 'people') };
    };
    const byDate = new Map(visited.map((row) => [row.date, row]));
    const noShowOf = (week: Span) => {
      const days = noShows.filter((row) => isIn(week, row.date));
      return { groups: sum(days, 'groups'), base: sum(days, 'base') };
    };
    const refused = declined.filter((row) => isIn(span, row.date));
    const usual = isRecorded(
      { from: addDays(day.today, -USUAL_WEEKS * WEEK_DAYS), to: day.today },
      since,
    );
    const shown = discovery?.filter((row) => isIn(span, row.date));
    const shownBefore = discovery?.filter((row) => isIn(before, row.date));

    return {
      from: span.from,
      to: span.to,
      today: day.today,
      isLatest,
      recordedFrom: since,
      comparableFrom:
        hasBefore || since === null ? null : addDays(since, 2 * WEEK_DAYS),
      days: datesIn(span).map((date) => ({
        date,
        ...groupsOf(byDate.get(date)),
        previousPeople: hasBefore
          ? (byDate.get(addDays(date, -WEEK_DAYS))?.people ?? 0)
          : null,
      })),
      visits: {
        current: total(span),
        previous: hasBefore ? total(before) : null,
        lastYear: isRecorded(lastYear, since) ? total(lastYear) : null,
      },
      upcoming: {
        from: day.today,
        to: addDays(day.today, WEEK_DAYS - 1),
        groups: sum(coming, 'groups'),
        people: sum(coming, 'people'),
        usualPeople: usual
          ? Math.round(sum(coming, 'usualPeople') / USUAL_WEEKS)
          : null,
      },
      declined: {
        groups: refused.length,
        recovered: refused.filter((row) => row.isRecovered).length,
        previousGroups: hasBefore ? declined.length - refused.length : null,
      },
      noShow: {
        ...noShowOf(span),
        previous: hasBefore ? noShowOf(before) : null,
      },
      discovery: shown
        ? {
            impressions: sum(shown, 'impressions'),
            pageViews: sum(shown, 'pageViews'),
            previousImpressions:
              shownBefore!.length === WEEK_DAYS
                ? sum(shownBefore!, 'impressions')
                : null,
          }
        : null,
      sales: sales?.[0]
        ? { current: sales[0], previous: hasBefore ? sales[1] : null }
        : null,
      action: isLatest
        ? chooseWeekAction({
            ...(await this.situation(db, store, day)),
            isLinked: store.restaurantId !== null,
            declined: { groups: refused.length, peak: peakOf(refused) },
            noShow: noShowOf(span),
            upcoming: usual
              ? coming.map((row) => ({
                  date: row.date,
                  people: row.people,
                  usualPeople: Math.round(row.usualPeople / USUAL_WEEKS),
                }))
              : [],
          })
        : null,
      hidden: canSeeSales ? [] : ['sales'],
    };
  }

  private visits(db: Tx, storeId: string, spans: readonly Span[]) {
    const dates = Prisma.join(
      spans.map((span) => sql`(${inSpan(storeId, span)})`),
      ' OR ',
    );
    return db.$queryRaw<DayCount[]>`
      SELECT res.service_date::text AS date, count(*)::int AS groups, sum(res.party_size)::int AS people
      FROM booking.reservations res
      WHERE (${dates}) AND ${IS_VISITED} GROUP BY res.service_date`;
  }

  private noShows(db: Tx, storeId: string, span: Span) {
    return db.$queryRaw<{ date: string; groups: number; base: number }[]>`
      SELECT res.service_date::text AS date, (count(*) FILTER (WHERE res.status = 'no_show'))::int AS groups,
        count(*)::int AS base
      FROM booking.reservations res
      WHERE ${inSpan(storeId, span)} AND ${IS_NO_SHOW_BASE} GROUP BY res.service_date`;
  }

  private declined(db: Tx, storeId: string, span: Span) {
    return db.$queryRaw<
      { date: string; minute: number | null; isRecovered: boolean }[]
    >`
      SELECT dec.service_date::text AS date, dec.start_minute AS minute,
        ${IS_RECOVERED} AS "isRecovered"
      FROM booking.declined_requests dec
      WHERE ${declinedIn(storeId, span)} AND ${DECLINED_FULL}`;
  }

  private async discovery(db: Tx, restaurantId: string | null, span: Span) {
    if (restaurantId === null) return null;
    return db.$queryRaw<
      { date: string; impressions: number; pageViews: number }[]
    >`
      SELECT met.date::text AS date, met.impressions, met.page_views AS "pageViews"
      FROM ads.daily_store_metrics met
      WHERE met.restaurant_id = ${restaurantId}::uuid AND met.date BETWEEN ${dateSql(span.from)} AND ${dateSql(span.to)}`;
  }

  /**
   * 今日からの 7 日の予約と、過去 4 週の «同じ時点で入っていた予約» の合計。
   * 過ぎた週の最終的な数と比べると、これから入る分だけ必ず少なく見えるので、その時点の数を復元する。
   */
  private coming(db: Tx, storeId: string, day: StoreDay, nowMs: number) {
    const now = sql`to_timestamp(${nowMs}::double precision / 1000)`;
    const today = dateSql(day.today);
    return db.$queryRaw<(DayCount & { usualPeople: number })[]>`
      SELECT cal.day::date::text AS date,
        (count(res.id) FILTER (WHERE wks.back = 0))::int AS groups,
        COALESCE(sum(res.party_size) FILTER (WHERE wks.back = 0), 0)::int AS people,
        COALESCE(sum(res.party_size) FILTER (WHERE wks.back > 0), 0)::int AS "usualPeople"
      FROM generate_series(${today}, ${today} + ${WEEK_DAYS - 1}::int, interval '1 day') AS cal(day)
      CROSS JOIN generate_series(0, ${USUAL_WEEKS}::int) AS wks(back)
      LEFT JOIN booking.reservations res ON res.store_id = ${storeId}::uuid
        AND res.service_date = cal.day::date - wks.back * 7
        AND ${BOOKED} AND res.source <> 'walk_in'
        AND res.confirmed_at <= ${now} - make_interval(days => wks.back * 7)
        AND (res.cancelled_at IS NULL OR res.cancelled_at > ${now} - make_interval(days => wks.back * 7))
      GROUP BY cal.day ORDER BY cal.day`;
  }

  private async situation(db: Tx, store: StoreContext, day: StoreDay) {
    const [row] = await db.$queryRaw<
      {
        isWebOpen: boolean;
        isWaitlistOpen: boolean;
        hasCoupon: boolean;
        hasMenu: boolean;
        photoCount: number;
      }[]
    >`
      SELECT cfg.web_enabled AND (cfg.web_paused_until IS NULL OR cfg.web_paused_until <= now()) AS "isWebOpen",
        cfg.waitlist_enabled AS "isWaitlistOpen",
        EXISTS (SELECT 1 FROM ads.coupons cpn WHERE cpn.store_id = cfg.store_id AND cpn.is_active
          AND ${dateSql(day.today)} BETWEEN cpn.valid_from AND cpn.valid_until) AS "hasCoupon",
        EXISTS (SELECT 1 FROM restaurant_menu_items item WHERE item.owner_store_id = cfg.store_id
          AND item.is_published) AS "hasMenu",
        (SELECT count(*)::int FROM dish_media dm WHERE dm.owner_store_id = cfg.store_id
          AND dm.media_type = 'image' AND dm.deleted_at IS NULL AND EXISTS (SELECT 1 ${LISTED_MENU_ITEM_OF_DM})) AS "photoCount"
      FROM booking.store_settings cfg WHERE cfg.store_id = ${store.storeId}::uuid`;
    // 受付の設定がまだ無い店舗。受け付けていないのと同じ
    return (
      row ?? {
        isWebOpen: false,
        isWaitlistOpen: false,
        hasCoupon: false,
        hasMenu: false,
        photoCount: 0,
      }
    );
  }
}

const isIn = ({ from, to }: Span, date: string) => from <= date && date <= to;

const sum = <K extends string>(
  rows: readonly Readonly<Record<K, number>>[],
  key: K,
): number => rows.reduce((total, row) => total + row[key], 0);

function datesIn({ from, to }: Span): string[] {
  const dates: string[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date);
  return dates;
}

/** いちばん多く断った曜日と時。時刻を聞く前に断ったものは数えない */
function peakOf(
  rows: readonly { date: string; minute: number | null }[],
): { dayOfWeek: number; hour: number } | null {
  const counts = new Map<string, number>();
  for (const { date, minute } of rows) {
    if (minute === null) continue;
    const key = `${dayOfWeek(date)}:${Math.floor(minute / 60)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const [peak] = [...counts].sort(
    ([a, x], [b, y]) => y - x || (a < b ? -1 : 1),
  );
  if (!peak) return null;
  const [weekday, hour] = peak[0].split(':').map(Number);
  return { dayOfWeek: weekday, hour };
}
