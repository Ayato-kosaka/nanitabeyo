/**
 * #2197 報酬の締めと振込。毎月末に締め、翌月の決まった日に振り込む。
 * 投稿者は日本に住む人だけなので、日付はどの端末でも日本時間で数える。
 *
 * 【設計】振込日・最低額・手数料は `ads.rule_versions` の行で決める。このファイルには書かない。
 */
import { toInstant, toServiceTime } from "../serviceDate";

const TIME_ZONE = "Asia/Tokyo";
const MIDNIGHT = 24;

export type PayoutRule = {
	/** 翌月の何日に振り込むか */
	payoutDay: number;
	/** これに満たない報酬は、翌月へ繰り越す */
	minPayoutMinor: number;
};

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

/** 振込の予定日。締めた月（`periodStart`）を省くと、今月に確定する分の日になる */
export function payoutDate(now: Date, payoutDay: number, periodStart = todayOf(now)): string {
	return `${monthStart(periodStart, 1).slice(0, 8)}${String(payoutDay).padStart(2, "0")}`;
}
