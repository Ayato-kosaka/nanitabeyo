import type { Span } from '@shared/domain/analytics';
import type { CsvValue } from '@shared/domain/import/export';
import { dayOfWeek } from '@shared/domain/serviceDate';
import { Prisma } from '../../../../../shared/prisma/client';
import type { StoreContext, Tx } from '../../../core/business';
import {
  BOOKED,
  DECLINED_FULL,
  declinedIn,
  inSpan,
  IS_NO_SHOW_BASE,
  IS_VISITED,
} from '../analytics/report-queries';
import { dateSql } from '../analytics/store-day';

const { sql } = Prisma;
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'] as const;
type Row = {
  date: string;
  booked: number;
  visited: number;
  people: number;
  cancelled: number;
  noShow: number;
  noShowBase: number;
  billed: number;
  sales: number | null;
  currency: string | null;
  declined: number;
  impressions: number | null;
  viewers: number | null;
  saves: number | null;
  pageViews: number | null;
  mapOpens: number | null;
  phoneCalls: number | null;
  siteOpens: number | null;
  reservations: number | null;
  visits: number | null;
};

/** #2194 営業日ごとの 1 行。条件は分析の画面と同じ部品（analytics/report-queries）から取る */
export async function readDailyFigures(
  db: Tx,
  store: StoreContext,
  span: Span,
): Promise<{ headers: string[]; rows: CsvValue[][] }> {
  const { storeId, restaurantId } = store;
  const count = (condition: Prisma.Sql) =>
    sql`(count(*) FILTER (WHERE ${condition}))::int`;
  const rows = await db.$queryRaw<Row[]>`
    WITH booked AS (
      SELECT res.service_date AS day,
        ${count(sql`res.source <> 'walk_in' AND res.status <> 'cancelled'`)} AS booked, ${count(IS_VISITED)} AS visited,
        COALESCE(sum(res.party_size) FILTER (WHERE ${IS_VISITED}), 0)::int AS people,
        ${count(sql`res.status = 'cancelled'`)} AS cancelled, ${count(sql`res.status = 'no_show'`)} AS no_show,
        ${count(IS_NO_SHOW_BASE)} AS no_show_base
      FROM booking.reservations res WHERE ${inSpan(storeId, span)} AND ${BOOKED} GROUP BY 1
    ), money AS (
      SELECT res.service_date AS day, res.bill_currency AS currency, count(*)::int AS billed,
        sum(res.bill_amount)::double precision AS sales,
        row_number() OVER (PARTITION BY res.service_date ORDER BY count(*) DESC, res.bill_currency) AS place
      FROM booking.reservations res
      WHERE ${inSpan(storeId, span)} AND ${IS_VISITED} AND res.bill_amount > 0 GROUP BY 1, 2
    ), refused AS (
      SELECT dec.service_date AS day, count(*)::int AS declined FROM booking.declined_requests dec
      WHERE ${declinedIn(storeId, span)} AND ${DECLINED_FULL} GROUP BY 1
    )
    SELECT cal.day::date::text AS date, COALESCE(booked.booked, 0) AS booked, COALESCE(booked.visited, 0) AS visited,
      COALESCE(booked.people, 0) AS people, COALESCE(booked.cancelled, 0) AS cancelled,
      COALESCE(booked.no_show, 0) AS "noShow", COALESCE(booked.no_show_base, 0) AS "noShowBase",
      COALESCE(money.billed, 0) AS billed, money.sales, money.currency, COALESCE(refused.declined, 0) AS declined,
      met.impressions, met.viewers, met.saves, met.page_views AS "pageViews", met.map_opens AS "mapOpens",
      met.phone_calls AS "phoneCalls", met.site_opens AS "siteOpens", met.reservations, met.visits
    FROM generate_series(${dateSql(span.from)}, ${dateSql(span.to)}, interval '1 day') AS cal(day)
    LEFT JOIN booked ON booked.day = cal.day::date
    LEFT JOIN money ON money.day = cal.day::date AND money.place = 1
    LEFT JOIN refused ON refused.day = cal.day::date
    LEFT JOIN ads.daily_store_metrics met ON met.restaurant_id = ${restaurantId}::uuid AND met.date = cal.day::date
    ORDER BY cal.day`;
  type Column = readonly [string, (row: Row) => CsvValue];
  const sales: Column[] = [
    ['会計額を登録した組数', (row) => row.billed],
    ['売上', (row) => row.sales],
    ['通貨', (row) => row.currency],
  ];
  // 集計していない日は空欄にする。0 と書くと «見られなかった» と読まれる
  const discovery: Column[] = [
    ['投稿の表示回数', (row) => row.impressions],
    ['投稿を表示した利用者数', (row) => row.viewers],
    ['投稿の保存', (row) => row.saves],
    ['店舗ページの閲覧', (row) => row.pageViews],
    ['地図', (row) => row.mapOpens],
    ['電話', (row) => row.phoneCalls],
    ['公式サイト', (row) => row.siteOpens],
    ['なに食べよからの予約', (row) => row.reservations],
    ['なに食べよからの来店', (row) => row.visits],
  ];
  const columns: Column[] = [
    ['日付', (row) => row.date],
    ['曜日', (row) => WEEKDAYS[dayOfWeek(row.date)]],
    ['来店人数', (row) => row.people],
    ['来店組数', (row) => row.visited],
    ['予約数', (row) => row.booked],
    ['キャンセル', (row) => row.cancelled],
    ['無断キャンセル', (row) => row.noShow],
    ['来店日を迎えた予約', (row) => row.noShowBase],
    ['満席によるお断り', (row) => row.declined],
    ...(store.permissions.has('analytics:read_sales') ? sales : []),
    ...(restaurantId === null ? [] : discovery),
  ];
  return {
    headers: columns.map(([header]) => header),
    rows: rows.map((row) => columns.map(([, value]) => value(row))),
  };
}
