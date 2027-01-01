import { Injectable } from '@nestjs/common';
import type { WeekReport, WeekReportInput } from '@shared/contracts/analytics';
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
import { LISTED_MENU_ITEM_OF_DM } from '../../dish-media/store-media';
import { DiscoveryReportService } from './discovery-report.service';
import { MetricsRollup } from './metrics-rollup.service';
import {
  type ReservationFacts,
  ReservationFactsService,
} from './reservation-facts.service';
import { dateSql, readStoreDay, type StoreDay } from './store-day';
import { readUpcoming } from './upcoming';

const { sql } = Prisma;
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
    await this.metrics.refreshQuietly(store);

    const [facts, upcoming, dishes] = await Promise.all([
      this.facts.read(store, { span, compare: compareSpan(span, compare) }),
      readUpcoming(db, this.ledger, storeId, day, nowMs),
      restaurantId === null
        ? null
        : this.discoveries.topDishes(
            { ...store, restaurantId },
            span,
            TOP_DISHES,
          ),
    ]);
    const { series, recordedFrom: since } = facts;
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
        (SELECT count(DISTINCT dm.media_path)::int FROM dish_media dm WHERE dm.owner_store_id = cfg.store_id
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

/** いちばん多く断った曜日と時。時刻を聞く前に断ったものは数えない */
function peakOf({ declined: { current } }: ReservationFacts): {
  dayOfWeek: number;
  hour: number;
  groups: number;
} | null {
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
