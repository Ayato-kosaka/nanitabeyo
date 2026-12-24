/**
 * #2197 報酬の締めと振込の日。毎月末に締め、翌月の末日までに振り込む。
 * 投稿者は日本に住む人だけなので、日付はどの端末でも日本時間で数える。
 */
import { toInstant, toServiceTime } from "../serviceDate";

const TIME_ZONE = "Asia/Tokyo";
const MIDNIGHT = 24;

const monthStart = (date: string, offset: number) => {
	const [year, month] = date.split("-").map(Number);
	return new Date(Date.UTC(year!, month! - 1 + offset, 1)).toISOString().slice(0, 10);
};
const todayOf = (now: Date) => toServiceTime(now, TIME_ZONE, MIDNIGHT).serviceDate;

/** いま振込の対象になる月（前月）の初日と、締めた瞬間 */
export function payoutPeriod(now: Date): { periodStart: string; closesAt: Date } {
	const today = todayOf(now);
	return { periodStart: monthStart(today, -1), closesAt: toInstant(monthStart(today, 0), 0, TIME_ZONE) };
}

/** 振込の予定日。前月までに確定した分は今月の末日、今月に確定した分は翌月の末日 */
export function payoutDate(now: Date, isClosed: boolean): string {
	const next = monthStart(todayOf(now), isClosed ? 1 : 2);
	return new Date(Date.parse(`${next}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}
