import { Injectable } from '@nestjs/common';
import type {
  DiscoveryCounts,
  DiscoveryDay,
  DiscoveryReport,
  DiscoveryReportInput,
  PostReport,
  PostSort,
  WeekDish,
} from '@shared/contracts/analytics';
import {
  compareSpan,
  daysIn,
  MIN_VIEWERS,
  type Span,
} from '@shared/domain/analytics';
import { Prisma } from '../../../../../shared/prisma/client';
import { BusinessTransaction, type StoreContext } from '../../../core/business';
import { StorageService } from '../../../core/storage/storage.service';
import {
  buildDishMediaThumbnailUrl,
  type ThumbnailUrlSource,
} from '../../dish-media/dish-media-thumbnail';
import { MetricsRollup } from './metrics-rollup.service';
import { datesIn } from './reservation-facts.service';
import { dateSql } from './store-day';

const { sql } = Prisma;
const MAX_POSTS = 50;

/** 集計の表の列 */
const COLUMNS = {
  impressions: sql`met.impressions`,
  viewers: sql`met.viewers`,
  completes: sql`met.completes`,
  saves: sql`met.saves`,
  pageViews: sql`met.page_views`,
  mapOpens: sql`met.map_opens`,
  phoneCalls: sql`met.phone_calls`,
  siteOpens: sql`met.site_opens`,
  reservations: sql`met.reservations`,
  visits: sql`met.visits`,
} satisfies Record<keyof DiscoveryCounts, Prisma.Sql>;
const NAMES = Object.keys(COLUMNS) as (keyof DiscoveryCounts)[];
const NO_COUNTS = Object.fromEntries(
  NAMES.map((name) => [name, 0]),
) as DiscoveryCounts;
const quoted = (name: string) => Prisma.raw(`"${name}"`);
const DAILY = Prisma.join(
  NAMES.map((name) => sql`${COLUMNS[name]} AS ${quoted(name)}`),
);
/** 期間で足したもの */
const TOTALS = Prisma.join(
  NAMES.map(
    (name) => sql`COALESCE(sum(${COLUMNS[name]}), 0)::int AS ${quoted(name)}`,
  ),
);

const IS_SHOWN = sql`counted.viewers >= ${MIN_VIEWERS}::int`;
/** 5 人に満たない投稿を、伏せた値の順に並べない（順番から値が分かってしまう） */
const shownFirst = (value: Prisma.Sql) =>
  sql`CASE WHEN ${IS_SHOWN} THEN ${value} END DESC NULLS LAST`;
const ORDERS: Record<PostSort, Prisma.Sql> = {
  impressions: shownFirst(sql`counted.impressions`),
  completes: shownFirst(
    sql`CASE WHEN med.media_type = 'video' THEN counted.completes::numeric / NULLIF(counted.impressions, 0) END`,
  ),
  saves: shownFirst(sql`counted.saves`),
  page_views: shownFirst(sql`counted."pageViews"`),
  reservations: sql`counted.reservations DESC`,
  visits: sql`counted.visits DESC`,
};

type PostRow = DiscoveryCounts &
  ThumbnailUrlSource & {
    mediaType: 'image' | 'video';
    postedMs: number;
    dishName: string | null;
    otherImageUrl: string | null;
    postCount: number;
  };
/** 店舗マスターに結び付いている店舗 */
type LinkedStore = { storeId: string; restaurantId: string };
type DayRow = DiscoveryDay & { hourly: number[]; updatedMs: number };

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
    { from, to, compare: wanted, sort }: DiscoveryReportInput,
  ): Promise<DiscoveryReport> {
    const { restaurantId } = store;
    if (restaurantId === null) return { state: 'not_linked' };
    await this.metrics.refreshQuietly(store);

    const span = { from, to };
    const compare = compareSpan(span, wanted);
    const [current, previous, posts] = await Promise.all([
      this.days(restaurantId, span),
      compare && this.days(restaurantId, compare),
      this.posts({ ...store, restaurantId }, span, sort, MAX_POSTS),
    ]);
    return {
      state: 'ready',
      from,
      to,
      updatedMs:
        current.length === 0
          ? null
          : Math.max(...current.map(({ updatedMs }) => updatedMs)),
      days: daysOf(span, current),
      compare,
      previous:
        compare && previous?.length === daysIn(compare)
          ? daysOf(compare, previous)
          : null,
      hours: Array.from({ length: 24 }, (_, hour) =>
        current.reduce((total, { hourly }) => total + (hourly[hour] ?? 0), 0),
      ),
      posts: posts.map((row) => this.toPost(row)),
      postCount: posts[0]?.postCount ?? 0,
    };
  }

  /** 週間レポートに出す、表示の多い料理。伏せる条件は投稿の一覧と同じ */
  async topDishes(
    store: LinkedStore,
    span: Span,
    limit: number,
  ): Promise<WeekDish[]> {
    const rows = await this.posts(store, span, 'impressions', limit);
    return rows
      .map((row) => this.toPost(row))
      .map(({ counts, dishMediaId, ...post }) => ({
        dishMediaId,
        dishName: post.dishName,
        mediaType: post.mediaType,
        thumbnailUrl: post.thumbnailUrl,
        impressions: counts?.impressions ?? null,
        reservations: post.reservations,
      }));
  }

  /** 期間の日ごとの数。isComplete は、すべての日の集計が残っているとき */
  async counts(
    restaurantId: string,
    span: Span,
  ): Promise<{ days: DiscoveryDay[]; isComplete: boolean }> {
    const rows = await this.days(restaurantId, span);
    return {
      days: daysOf(span, rows),
      isComplete: rows.length === daysIn(span),
    };
  }

  private days(restaurantId: string, span: Span): Promise<DayRow[]> {
    return this.transaction.db.$queryRaw<DayRow[]>`
      SELECT met.date::text AS date, ${DAILY}, met.hourly_impressions AS hourly,
        (extract(epoch FROM met.updated_at) * 1000)::double precision AS "updatedMs"
      FROM ads.daily_store_metrics met WHERE ${inSpan(restaurantId, span)} ORDER BY met.date`;
  }

  /**
   * 料理名は、投稿を付けた自店の料理の名前とする。同じ種類の料理が複数ある場合に、料理カテゴリーの名前だけでは区別できないため。
   * 料理に付けていない投稿は、料理カテゴリーの名前とする。
   *
   * 【設計】
   * - 料理カテゴリーは、期間の中で最後に集計した日のものとする。後で料理の種類を変えても、前の期間の料理名は変わらない。
   *   料理の名前は、そのカテゴリーの料理だけを使う。
   * - 複数の料理に付けた写真・投稿（複製した料理など）は、すべての名前を並べる。
   * - 削除した料理だけに付いている場合は、削除した料理の名前を使う。削除の後も、前の期間の数字がどの料理のものか分かるようにする。
   */
  private posts(
    { storeId, restaurantId }: LinkedStore,
    span: Span,
    sort: PostSort,
    limit: number,
  ): Promise<PostRow[]> {
    return this.transaction.db.$queryRaw<PostRow[]>`
      WITH counted AS (
        SELECT met.dish_media_id, ${TOTALS},
          (array_agg(met.dish_category_id ORDER BY met.date DESC) FILTER (WHERE met.dish_category_id IS NOT NULL))[1] AS category_id
        FROM ads.daily_metrics met
        WHERE ${inSpan(restaurantId, span)} GROUP BY met.dish_media_id
      )
      SELECT counted.*, med.id, med.thumbnail_path, med.thumbnail_processing_status, med.media_type AS "mediaType",
        (extract(epoch FROM med.created_at) * 1000)::double precision AS "postedMs",
        COALESCE(item.name, NULLIF(cat.labels->>'ja', ''), cat.label_en) AS "dishName",
        CASE WHEN med.thumbnail_path = '' THEN COALESCE(emb.thumbnail_url, NULLIF(cat.image_url, '')) END AS "otherImageUrl",
        (count(*) OVER ())::int AS "postCount"
      FROM counted JOIN dish_media med ON med.id = counted.dish_media_id AND med.deleted_at IS NULL
      JOIN dishes dsh ON dsh.id = med.dish_id JOIN dish_categories cat ON cat.id = COALESCE(counted.category_id, dsh.category_id)
      LEFT JOIN dish_media_external_embeddings emb ON emb.dish_media_id = med.id
      LEFT JOIN LATERAL (
        SELECT COALESCE(
          string_agg(DISTINCT itm.name, '、') FILTER (WHERE itm.deleted_at IS NULL),
          string_agg(DISTINCT itm.name, '、')) AS name
        FROM restaurant_menu_item_media link
        JOIN restaurant_menu_items itm ON itm.id = link.menu_item_id AND itm.owner_store_id = ${storeId}::uuid
        JOIN dishes own ON own.id = itm.dish_id AND own.category_id = cat.id
        WHERE link.dish_media_id = med.id
      ) item ON true
      ORDER BY ${ORDERS[sort]}, ${ORDERS.impressions}, med.id LIMIT ${limit}::int`;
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

const inSpan = (restaurantId: string, { from, to }: Span) =>
  sql`met.restaurant_id = ${restaurantId}::uuid AND met.date BETWEEN ${dateSql(from)} AND ${dateSql(to)}`;

function daysOf(span: Span, rows: readonly DayRow[]): DiscoveryDay[] {
  const byDate = new Map(
    rows.map(({ hourly: _hourly, updatedMs: _updatedMs, ...row }) => [
      row.date,
      row,
    ]),
  );
  return datesIn(span).map(
    (date) => byDate.get(date) ?? { date, ...NO_COUNTS },
  );
}
