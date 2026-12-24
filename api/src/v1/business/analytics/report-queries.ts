import type { Groups, Sales } from '@shared/contracts/analytics';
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
/** 来店の時。営業日の 0 時から数えるので、翌 1 時は 25 になる */
export const hourSql = (day: StoreDay) =>
  sql`floor(extract(epoch FROM (res.start_at AT TIME ZONE ${day.timeZone}) - res.service_date) / 3600)::int`;
export const IS_VISITED = sql`res.status IN ${VISITED}`;
/** 来店か無断キャンセルのどちらかになった予約。飛び込みには無断キャンセルが無いので入れない */
export const IS_NO_SHOW_BASE = sql`res.source <> 'walk_in' AND (res.status = 'no_show' OR ${IS_VISITED})`;

export const groupsOf = (row: Groups | undefined): Groups => ({
  groups: row?.groups ?? 0,
  people: row?.people ?? 0,
});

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

/** 会計額の入った来店の合計。通貨が混ざる店舗では、いちばん多い通貨だけを出す（足し合わせると意味の無い額になる） */
export async function salesIn(
  db: Tx,
  storeId: string,
  span: Span,
): Promise<Sales | null> {
  const [row] = await db.$queryRaw<Sales[]>`
    SELECT res.bill_currency AS currency, sum(res.bill_amount)::double precision AS amount,
      count(*)::int AS groups, sum(res.party_size)::int AS people
    FROM booking.reservations res
    WHERE ${inSpan(storeId, span)} AND ${IS_VISITED} AND res.bill_amount > 0
    GROUP BY res.bill_currency ORDER BY groups DESC, currency LIMIT 1`;
  return row ?? null;
}
