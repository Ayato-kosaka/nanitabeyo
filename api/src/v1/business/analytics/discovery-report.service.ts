import { Injectable } from '@nestjs/common';
import type {
  AnalyticsPeriodInput,
  DiscoveryCounts,
  DiscoveryReport,
  PostReport,
} from '@shared/contracts/analytics';
import {
  daysIn,
  MIN_VIEWERS,
  type Span,
  spanBefore,
} from '@shared/domain/analytics';
import { Prisma } from '../../../../../shared/prisma/client';
import { BusinessTransaction, type StoreContext } from '../../../core/business';
import { StorageService } from '../../../core/storage/storage.service';
import {
  buildDishMediaThumbnailUrl,
  type ThumbnailUrlSource,
} from '../../dish-media/dish-media-thumbnail';
import { MetricsRollup } from './metrics-rollup.service';
import { dateSql } from './store-day';

const { sql } = Prisma;
const MAX_POSTS = 50;

/** 集計の表の列を、期間で足したもの */
const COUNTS = sql`
  COALESCE(sum(met.impressions), 0)::int AS impressions, COALESCE(sum(met.viewers), 0)::int AS viewers,
  COALESCE(sum(met.completes), 0)::int AS completes, COALESCE(sum(met.saves), 0)::int AS saves,
  COALESCE(sum(met.page_views), 0)::int AS "pageViews", COALESCE(sum(met.map_opens), 0)::int AS "mapOpens",
  COALESCE(sum(met.phone_calls), 0)::int AS "phoneCalls", COALESCE(sum(met.site_opens), 0)::int AS "siteOpens",
  COALESCE(sum(met.reservations), 0)::int AS reservations, COALESCE(sum(met.visits), 0)::int AS visits`;

type PostRow = DiscoveryCounts &
  ThumbnailUrlSource & {
    mediaType: 'image' | 'video';
    postedMs: number;
    dishName: string | null;
    otherImageUrl: string | null;
    postCount: number;
  };

/** #2194 «なに食べよ» で見られた数と、そこから来た予約・来店 */
@Injectable()
export class DiscoveryReportService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly metrics: MetricsRollup,
    private readonly storage: StorageService,
  ) {}

  async read(
    store: StoreContext,
    { from, to }: AnalyticsPeriodInput,
  ): Promise<DiscoveryReport> {
    const { restaurantId } = store;
    if (restaurantId === null) return { state: 'not_linked' };
    await this.metrics.refreshQuietly(store);

    const { db } = this.transaction;
    const span = { from, to };
    const before = spanBefore(span);
    const inSpan = (dates: Span) =>
      sql`met.restaurant_id = ${restaurantId}::uuid AND met.date BETWEEN ${dateSql(dates.from)} AND ${dateSql(dates.to)}`;
    const totalsIn = async (dates: Span) => {
      const [{ countedDays, updatedMs, ...counts }] = await db.$queryRaw<
        (DiscoveryCounts & { countedDays: number; updatedMs: number | null })[]
      >`
        SELECT ${COUNTS}, count(*)::int AS "countedDays",
          (extract(epoch FROM max(met.updated_at)) * 1000)::double precision AS "updatedMs"
        FROM ads.daily_store_metrics met WHERE ${inSpan(dates)}`;
      return { counts, countedDays, updatedMs };
    };
    const [current, previous, days, posts] = await Promise.all([
      totalsIn(span),
      totalsIn(before),
      db.$queryRaw<
        {
          date: string;
          impressions: number;
          pageViews: number;
          hourly: number[];
        }[]
      >`
        SELECT met.date::text AS date, met.impressions, met.page_views AS "pageViews", met.hourly_impressions AS hourly
        FROM ads.daily_store_metrics met WHERE ${inSpan(span)} ORDER BY met.date`,
      db.$queryRaw<PostRow[]>`
        WITH counted AS (
          SELECT met.dish_media_id, ${COUNTS} FROM ads.daily_metrics met WHERE ${inSpan(span)} GROUP BY met.dish_media_id
        )
        SELECT counted.*, med.id, med.thumbnail_path, med.thumbnail_processing_status, med.media_type AS "mediaType",
          (extract(epoch FROM med.created_at) * 1000)::double precision AS "postedMs",
          COALESCE(cat.labels->>'ja', cat.labels->>'en') AS "dishName",
          CASE WHEN med.render_type = 'external_embed' THEN COALESCE(emb.thumbnail_url, cat.image_url) END AS "otherImageUrl",
          (count(*) OVER ())::int AS "postCount"
        FROM counted JOIN dish_media med ON med.id = counted.dish_media_id AND med.deleted_at IS NULL
        JOIN dishes dsh ON dsh.id = med.dish_id JOIN dish_categories cat ON cat.id = dsh.category_id
        LEFT JOIN dish_media_external_embeddings emb ON emb.dish_media_id = med.id
        ORDER BY visits DESC, reservations DESC, impressions DESC, med.id LIMIT ${MAX_POSTS}`,
    ]);

    return {
      state: 'ready',
      from,
      to,
      updatedMs: current.updatedMs,
      totals: current.counts,
      previous:
        previous.countedDays === daysIn(before) ? previous.counts : null,
      days: days.map(({ date, impressions, pageViews }) => ({
        date,
        impressions,
        pageViews,
      })),
      hours: Array.from({ length: 24 }, (_, hour) =>
        days.reduce((total, { hourly }) => total + (hourly[hour] ?? 0), 0),
      ),
      posts: posts.map((row) => this.toPost(row)),
      postCount: posts[0]?.postCount ?? 0,
    };
  }

  private toPost(row: PostRow): PostReport {
    const { impressions, viewers, completes, saves } = row;
    const { pageViews, mapOpens, phoneCalls, siteOpens } = row;
    return {
      dishMediaId: row.id,
      dishName: row.dishName,
      mediaType: row.mediaType,
      thumbnailUrl:
        buildDishMediaThumbnailUrl(this.storage, row) ?? row.otherImageUrl,
      postedMs: row.postedMs,
      counts:
        viewers < MIN_VIEWERS
          ? null
          : {
              impressions,
              viewers,
              completes,
              saves,
              pageViews,
              mapOpens,
              phoneCalls,
              siteOpens,
            },
      reservations: row.reservations,
      visits: row.visits,
    };
  }
}
