import { FULL_REASONS, type Span } from '@shared/domain/analytics';
import { Prisma } from '../../../../../shared/prisma/client';
import type { Tx } from '../../../core/business';
import { dateSql, type StoreDay, VISITED } from './store-day';

const { sql } = Prisma;

/** その店舗の、期間内の予約 */
export const inSpan = (storeId: string, { from, to }: Span) =>
  sql`res.store_id = ${storeId}::uuid AND res.service_date BETWEEN ${dateSql(from)} AND ${dateSql(to)}`;

/** 店舗が一度でも受けた予約と飛び込み。確定の前に取りやめたものと、押し間違いで消したものは入れない */
export const BOOKED = sql`res.confirmed_at IS NOT NULL AND res.status <> 'deleted'`;
const minutesInto = (day: StoreDay, unit: number) =>
  sql`floor(extract(epoch FROM (res.start_at AT TIME ZONE ${day.timeZone}) - res.service_date) / ${unit}::int)::int`;
/** 来店の時と分。営業日の 0 時から数えるので、翌 1 時は 25 時（1500 分）になる */
export const hourSql = (day: StoreDay) => minutesInto(day, 3600);
export const minuteSql = (day: StoreDay) => minutesInto(day, 60);
export const IS_VISITED = sql`res.status IN ${VISITED}`;
/** 来店か無断キャンセルのどちらかになった予約。飛び込みには無断キャンセルが無いので入れない */
export const IS_NO_SHOW_BASE = sql`res.source <> 'walk_in' AND (res.status = 'no_show' OR ${IS_VISITED})`;

/** 満席で断ったもの */
export const DECLINED_FULL = sql`dec.reason = ANY(${[...FULL_REASONS]}::text[])`;
export const declinedIn = (storeId: string, { from, to }: Span) =>
  sql`dec.store_id = ${storeId}::uuid AND dec.service_date BETWEEN ${dateSql(from)} AND ${dateSql(to)}`;

/** 予約の記録が始まった営業日 */
export async function recordedFrom(
  db: Tx,
  storeId: string,
): Promise<string | null> {
  const [row] = await db.$queryRaw<{ date: string | null }[]>`
    SELECT min(res.service_date)::text AS date FROM booking.reservations res
    WHERE res.store_id = ${storeId}::uuid AND ${BOOKED}`;
  return row.date;
}
