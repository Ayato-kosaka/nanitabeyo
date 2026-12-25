import { Injectable } from '@nestjs/common';
import type {
  Groups,
  WeekReport,
  WeekReportInput,
} from '@shared/contracts/analytics';
import {
  compareSpan,
  isRecorded,
  spanBefore,
  totalFacts,
  WEEK_DAYS,
  weekActions,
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
import { LedgerRepository } from '../../../core/ledger';
import { DiscoveryReportService } from './discovery-report.service';
import { MetricsRollup } from './metrics-rollup.service';
import { BOOKED } from './report-queries';
import {
  type ReservationFacts,
  ReservationFactsService,
} from './reservation-facts.service';
import { readCalendar } from './store-calendar';
import { dateSql, readStoreDay, type StoreDay } from './store-day';

const { sql } = Prisma;
/** «いつもの数» を出すのに使う週の数 */
const USUAL_WEEKS = 4;
const TOP_DISHES = 5;

/** #2194 直近 7 日のまとめ */
@Injectable()
export class WeekReportService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerRepository,
    private readonly facts: ReservationFactsService,
    private readonly metrics: MetricsRollup,
    private readonly discoveries: DiscoveryReportService,
  ) {}

  async read(
    store: StoreContext,
    { to, compare }: WeekReportInput,
  ): Promise<WeekReport> {
    const { db } = this.transaction;
    const { storeId, restaurantId } = store;
    const nowMs = Date.now();
    const day = await readStoreDay(db, store, nowMs);
    const yesterday = addDays(day.today, -1);
    if (to !== undefined && to > yesterday) {
      throw badRequest('VALIDATION_ERROR', 'the week has not ended yet');
    }
    const span = weekEnding(to ?? yesterday);
    const isLatest = span.to === yesterday;
    const ahead = { from: day.today, to: addDays(day.today, WEEK_DAYS - 1) };
    await this.metrics.refreshQuietly(store);

    const [facts, coming, calendar, dishes] = await Promise.all([
      this.facts.read(store, { span, compare: compareSpan(span, compare) }),
      this.coming(db, storeId, day, nowMs),
      readCalendar(db, this.ledger, storeId, [ahead]),
      restaurantId === null
        ? null
        : this.discoveries.topDishes(restaurantId, span, TOP_DISHES),
    ]);
    const { series, recordedFrom: since } = facts;
    const hasUsual = isRecorded(
      { from: addDays(day.today, -USUAL_WEEKS * WEEK_DAYS), to: day.today },
      since,
    );
    const upcoming = coming.map(({ date, groups, people, pastPeople }) => ({
      date,
      isClosed: calendar.isClosedOn(date) && groups === 0,
      groups,
      people,
      usualPeople: hasUsual ? Math.round(pastPeople / USUAL_WEEKS) : null,
    }));
    const total = totalFacts(series.days);
    return {
      from: span.from,
      to: span.to,
      today: day.today,
      isLatest,
      recordedFrom: since,
      comparableFrom:
        since === null || isRecorded(spanBefore(span), since)
          ? null
          : addDays(since, 2 * WEEK_DAYS),
      ...series,
      currency: facts.currency,
      channels: facts.breakdowns.source,
      upcoming,
      dishes,
      actions: isLatest
        ? weekActions({
            ...(await this.situation(db, store, day)),
            isLinked: restaurantId !== null,
            declined: { groups: total.declined, peak: peakOf(facts) },
            noShow: { groups: total.noShow, base: total.noShowBase },
            upcoming: upcoming.flatMap(
              ({ date, isClosed, people, usualPeople }) =>
                usualPeople === null || isClosed
                  ? []
                  : [{ date, people, usualPeople }],
            ),
          })
        : [],
      generatedMs: nowMs,
      hidden: store.permissions.has('analytics:read_sales') ? [] : ['sales'],
    };
  }

  /**
   * 今日からの 7 日の予約と、過去 4 週の «同じ時点で入っていた予約» の合計。
   * 過ぎた週の最終的な数と比べると、これから入る分だけ必ず少なく見えるので、その時点の数を復元する。
   */
  private coming(db: Tx, storeId: string, day: StoreDay, nowMs: number) {
    const now = sql`to_timestamp(${nowMs}::double precision / 1000)`;
    const today = dateSql(day.today);
    return db.$queryRaw<(Groups & { date: string; pastPeople: number })[]>`
      SELECT cal.day::date::text AS date,
        (count(res.id) FILTER (WHERE wks.back = 0))::int AS groups,
        COALESCE(sum(res.party_size) FILTER (WHERE wks.back = 0), 0)::int AS people,
        COALESCE(sum(res.party_size) FILTER (WHERE wks.back > 0), 0)::int AS "pastPeople"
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
        EXISTS (SELECT 1 FROM restaurant_menus men WHERE men.owner_store_id = cfg.store_id
          AND men.is_published AND men.deleted_at IS NULL) AS "hasMenu",
        (SELECT count(*)::int FROM restaurant_photos pho WHERE pho.owner_store_id = cfg.store_id AND pho.is_published) AS "photoCount"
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

/** いちばん多く断った曜日と時。時刻を聞く前に断ったものは数えない */
function peakOf({
  declined: { current },
}: ReservationFacts): { dayOfWeek: number; hour: number; groups: number } | null {
  const counts = new Map<string, number>();
  for (const { date, hour, groups } of current) {
    if (hour === null) continue;
    const key = `${dayOfWeek(date)}:${hour}`;
    counts.set(key, (counts.get(key) ?? 0) + groups);
  }
  const [peak] = [...counts].sort(
    ([a, x], [b, y]) => y - x || (a < b ? -1 : 1),
  );
  if (!peak) return null;
  const [weekday, hour] = peak[0].split(':').map(Number);
  return { dayOfWeek: weekday, hour, groups: peak[1] };
}
