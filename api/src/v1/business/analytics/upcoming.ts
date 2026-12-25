import type { Groups, UpcomingDay } from '@shared/contracts/analytics';
import { isRecorded, WEEK_DAYS } from '@shared/domain/analytics';
import { addDays } from '@shared/domain/serviceDate';
import { Prisma } from '../../../../../shared/prisma/client';
import type { Tx } from '../../../core/business';
import type { LedgerRepository } from '../../../core/ledger';
import { recordedFrom } from './report-queries';
import { readCalendar } from './store-calendar';
import { dateSql, type StoreDay } from './store-day';

const { sql } = Prisma;
/** «いつもの数» を出すのに使う週の数 */
const USUAL_WEEKS = 4;

/** 台帳と同じ数え方。承認待ちを含み、お客様が入力している途中の仮予約と、無断キャンセルになった今週の予約を含まない */
const COUNTED = sql`res.status NOT IN ('hold', 'deleted') AND res.source <> 'walk_in'
  AND res.cancel_reason IS DISTINCT FROM 'hold_expired' AND (wks.back > 0 OR res.status <> 'no_show')`;

/**
 * 今日からの 7 日の予約と、過去 4 週の «同じ時点で入っていた予約» の平均。
 * 過ぎた週の最終的な数と比べると、これから入る分だけ必ず少なく見えるので、その時点の数を復元する。
 */
export async function readUpcoming(
  db: Tx,
  ledger: LedgerRepository,
  storeId: string,
  day: StoreDay,
  nowMs: number,
): Promise<UpcomingDay[]> {
  // ホームと週間レポートは別の時刻に読む。比べる時点を正時にそろえ、同じ時間帯に開いた 2 つの画面で違う増減を出さない
  const hourMs = 3_600_000;
  const now = sql`to_timestamp(${Math.floor(nowMs / hourMs) * hourMs}::double precision / 1000)`;
  const today = dateSql(day.today);
  const [rows, calendar, since] = await Promise.all([
    db.$queryRaw<(Groups & { date: string; pastPeople: number })[]>`
      SELECT cal.day::date::text AS date,
        (count(res.id) FILTER (WHERE wks.back = 0))::int AS groups,
        COALESCE(sum(res.party_size) FILTER (WHERE wks.back = 0), 0)::int AS people,
        COALESCE(sum(res.party_size) FILTER (WHERE wks.back > 0), 0)::int AS "pastPeople"
      FROM generate_series(${today}, ${today} + ${WEEK_DAYS - 1}::int, interval '1 day') AS cal(day)
      CROSS JOIN generate_series(0, ${USUAL_WEEKS}::int) AS wks(back)
      LEFT JOIN booking.reservations res ON res.store_id = ${storeId}::uuid
        AND res.service_date = cal.day::date - wks.back * 7
        AND ${COUNTED}
        AND (wks.back = 0 OR res.created_at <= ${now} - make_interval(days => wks.back * 7))
        AND (res.cancelled_at IS NULL OR (wks.back > 0
          AND res.cancelled_at > ${now} - make_interval(days => wks.back * 7)))
      GROUP BY cal.day ORDER BY cal.day`,
    readCalendar(db, ledger, storeId, [
      { from: day.today, to: addDays(day.today, WEEK_DAYS - 1) },
    ]),
    recordedFrom(db, storeId),
  ]);
  const hasUsual = isRecorded(
    { from: addDays(day.today, -USUAL_WEEKS * WEEK_DAYS), to: day.today },
    since,
  );
  return rows.map(({ date, groups, people, pastPeople }) => ({
    date,
    isClosed: calendar.isClosedOn(date) && groups === 0,
    groups,
    people,
    usualPeople: hasUsual ? Math.round(pastPeople / USUAL_WEEKS) : null,
  }));
}
