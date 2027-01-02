import { Injectable } from '@nestjs/common';
import { addDays } from '@shared/domain/serviceDate';
import { Prisma } from '../../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../../core/business';
import { AppLoggerService } from '../../../core/logger/logger.service';
import {
  dateSql,
  dayStart,
  readStoreDay,
  serviceDateSql,
  type StoreDay,
} from './store-day';

const { sql } = Prisma;
/** 予約の取り消しは後から起きる。この日数だけ、毎回さかのぼって数え直す */
const RECOUNT_DAYS = 35;
/** 初めて集計する店舗で、さかのぼる日数（去年の同じ週と比べられる長さ） */
const FIRST_DAYS = 400;
/** 画面を開いたとき、これより古ければ数え直す */
const FRESH_MS = 60 * 60_000;

type LinkedStore = { storeId: string; restaurantId: string; timezone: string };

/**
 * #2194 表示・地図・予約・来店を、店の営業日ごとに数えて置いておく。
 *
 * 【設計】
 * - 分析の画面は、ここが作った表だけを読む。生の記録（全店の表示の 1 回 1 回）を画面から数えると、
 *   店が増えるほど遅くなる。BigQuery は 1 日遅れで、店ごとに見せる仕組みも無いので使わない。
 * - 毎晩まとめて数え、画面を開いたときに 1 時間より古ければその店だけ数え直す。
 *   定期の処理が止まっていても、開いた店舗の数字は古くならない。
 * - 数え直しは、その期間のすべての行を今の記録に合わせる。何度流しても同じ結果になる。
 *   ただし、投稿ごとの行の料理カテゴリーは、最初に集計した時点の値を変えない（#2377）。
 */
@Injectable()
export class MetricsRollup {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly logger: AppLoggerService,
  ) {}

  /** 毎晩の定期から呼ぶ。1 店舗の失敗で、ほかの店舗を止めない */
  async runAll(): Promise<{ stores: number; failed: number }> {
    const rows = await this.transaction.db.stores.findMany({
      where: {
        restaurant_id: { not: null },
        verification_status: 'verified',
        status: { not: 'closed' },
      },
      select: { id: true, restaurant_id: true, timezone: true },
      orderBy: { id: 'asc' },
    });
    let failed = 0;
    for (const row of rows) {
      try {
        const { id, timezone } = row;
        await this.refresh(
          { storeId: id, restaurantId: row.restaurant_id!, timezone },
          { isForced: true },
        );
      } catch (error) {
        failed += 1;
        this.logger.error('MetricsRollupFailed', 'MetricsRollup', {
          storeId: row.id,
          name: (error as Error).name,
        });
      }
    }
    return { stores: rows.length, failed };
  }

  /**
   * 画面を開いたときに呼ぶ。数え直しに失敗しても、画面はいまある数字で開く
   * （画面には集計した時刻が出るので、古いことは分かる）
   */
  async refreshQuietly(store: {
    storeId: string;
    restaurantId: string | null;
    timezone: string;
  }): Promise<void> {
    const { restaurantId } = store;
    if (restaurantId === null) return;
    try {
      await this.refresh({ ...store, restaurantId });
    } catch (error) {
      this.logger.error('MetricsRollupFailed', 'MetricsRollup', {
        storeId: store.storeId,
        name: (error as Error).name,
      });
    }
  }

  /** 店舗 1 つぶん。新しければ何もしない */
  async refresh(
    store: LinkedStore,
    { isForced = false }: { isForced?: boolean } = {},
  ): Promise<void> {
    const { db } = this.transaction;
    if (!isForced && (await this.isFresh(db, store.restaurantId))) return;
    const day = await readStoreDay(db, store);
    await this.transaction.run(
      async (tx) => {
        const [lock] = await tx.$queryRaw<{ ok: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(hashtextextended(${`metrics:${store.restaurantId}`}, 0)) AS ok`;
        // ほかの人が同じ店舗を数えている最中。待たずに、いまある数字を見せる
        if (!lock.ok) return;
        const newest = await tx.daily_store_metrics.findFirst({
          where: { restaurant_id: store.restaurantId },
          orderBy: { date: 'desc' },
          select: { date: true },
        });
        const known = newest?.date.toISOString().slice(0, 10);
        const recount = addDays(day.today, -RECOUNT_DAYS);
        const from = !known
          ? addDays(day.today, -FIRST_DAYS)
          : known < recount
            ? known
            : recount;
        await this.recount(tx, store.restaurantId, day, from);
      },
      { timeoutMs: 30_000 },
    );
  }

  private async isFresh(db: Tx, restaurantId: string): Promise<boolean> {
    const { _max } = await db.daily_store_metrics.aggregate({
      where: { restaurant_id: restaurantId },
      _max: { updated_at: true },
    });
    return (
      _max.updated_at !== null &&
      Date.now() - _max.updated_at.getTime() < FRESH_MS
    );
  }

  private async recount(
    tx: Tx,
    restaurantId: string,
    day: StoreDay,
    from: string,
  ): Promise<void> {
    const store = sql`${restaurantId}::uuid`;
    const [first, last] = [dateSql(from), dateSql(day.today)];
    const start = sql`${dayStart(day, from)}`;
    const dateOf = (column: Prisma.Sql) => serviceDateSql(day, column);
    // 投稿 1 つ・1 日ごとの «起きたこと» を 1 本の列に並べる。店の関係者が見たものは入れない
    const events = sql`
      staff AS (
        SELECT mem.user_id FROM business.members mem JOIN business.stores sto ON sto.organization_id = mem.organization_id
        WHERE sto.restaurant_id = ${store} AND sto.verification_status = 'verified' AND mem.status = 'active'
      ), post AS (
        SELECT med.id FROM dish_media med JOIN dishes dsh ON dsh.id = med.dish_id WHERE dsh.restaurant_id = ${store}
      ), happened AS (
        SELECT 'impression' AS kind, imp.dish_media_id AS post_id, imp.user_id, imp.created_at AS at
        FROM post JOIN dish_media_impressions imp ON imp.dish_media_id = post.id
        WHERE imp.created_at >= ${start} AND imp.user_id NOT IN (SELECT user_id FROM staff)
        UNION ALL
        SELECT 'complete', vie.dish_media_id, vie.user_id, vie.started_at
        FROM post JOIN dish_media_views vie ON vie.dish_media_id = post.id
        WHERE vie.started_at >= ${start} AND vie.is_completed AND vie.user_id NOT IN (SELECT user_id FROM staff)
        UNION ALL
        SELECT 'save', post.id, rea.user_id, rea.created_at
        FROM post JOIN reactions rea ON rea.target_type = 'dish_media' AND rea.action_type = 'save' AND rea.target_id = post.id::text
        WHERE rea.created_at >= ${start} AND rea.user_id NOT IN (SELECT user_id FROM staff)
        UNION ALL
        SELECT oev.kind, oev.dish_media_id, oev.actor_user_id, oev.occurred_at
        FROM ads.outcome_events oev
        WHERE oev.restaurant_id = ${store} AND oev.occurred_at >= ${start} AND oev.invalid_reason IS NULL
      ), dated AS (
        SELECT kind, post_id, user_id, ${dateOf(sql`at`)} AS day,
          extract(hour FROM at AT TIME ZONE ${day.timeZone})::int AS hour
        FROM happened
      )`;
    const count = (kind: string) =>
      sql`(count(*) FILTER (WHERE kind = ${kind}))::int`;
    const counts = sql`${count('impression')}, (count(DISTINCT user_id) FILTER (WHERE kind = 'impression'))::int,
      ${count('complete')}, ${count('save')}, ${count('page_view')}, ${count('map_open')}, ${count('phone_call')},
      ${count('site_open')}, ${count('reservation')}, ${count('visit')}`;
    const names = [
      'impressions',
      'viewers',
      'completes',
      'saves',
      'page_views',
      'map_opens',
      'phone_calls',
      'site_opens',
      'reservations',
      'visits',
    ].map((name) => Prisma.raw(name));
    const columns = Prisma.join(names);

    // 日 × 24 時間を副問い合わせで引くと、初回の 400 日ぶんで 1 万回の走査になる
    const hourly = sql`ARRAY[${Prisma.join(
      Array.from(
        { length: 24 },
        (_, hour) =>
          sql`(count(*) FILTER (WHERE kind = 'impression' AND hour = ${hour}))::int`,
      ),
    )}]`;

    // 料理カテゴリーは、最初に集計した時点の値を残す。店舗が料理の種類を変えても、先月の «ラーメン 3 件» を «うどん 3 件» に変えない
    await tx.$executeRaw`
      WITH ${events}, counted AS (
        SELECT post_id, day, ${counts} FROM dated
        WHERE post_id IS NOT NULL AND day BETWEEN ${first} AND ${last}
        GROUP BY post_id, day
      )
      INSERT INTO ads.daily_metrics AS met (restaurant_id, dish_media_id, date, ${columns}, dish_category_id)
      SELECT ${store}, counted.*, dsh.category_id
      FROM counted JOIN dish_media med ON med.id = counted.post_id JOIN dishes dsh ON dsh.id = med.dish_id
      ON CONFLICT (restaurant_id, date, dish_media_id) DO UPDATE SET
        ${Prisma.join(names.map((name) => sql`${name} = EXCLUDED.${name}`))},
        dish_category_id = COALESCE(met.dish_category_id, EXCLUDED.dish_category_id), updated_at = now()`;
    // 数え直して 0 件になった行。上の文が書いた行の updated_at は、この処理の開始の時刻（now()）と同じになる
    await tx.$executeRaw`
      DELETE FROM ads.daily_metrics WHERE restaurant_id = ${store} AND date >= ${first} AND updated_at <> now()`;
    await tx.$executeRaw`DELETE FROM ads.daily_store_metrics WHERE restaurant_id = ${store} AND date >= ${first}`;
    await tx.$executeRaw`
      WITH ${events}
      INSERT INTO ads.daily_store_metrics (restaurant_id, date, ${columns}, hourly_impressions)
      SELECT ${store}, cal.day::date, ${counts}, ${hourly}
      FROM generate_series(${first}, ${last}, interval '1 day') AS cal(day)
      LEFT JOIN dated ON dated.day = cal.day::date
      GROUP BY cal.day`;
  }
}
