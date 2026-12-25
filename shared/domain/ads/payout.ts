/**
 * #2197 報酬の締めと振込。毎月末に締め、翌月の決まった日に振り込む。
 * 投稿者は日本に住む人だけなので、日付はどの端末でも日本時間で数える。
 *
 * 【設計】振込日・最低額・手数料は `ads.rule_versions` の行で決める。このファイルには書かない。
 */
import { mulDiv } from "../money";
import { toInstant, toServiceTime } from "../serviceDate";

export const PAYOUT_TIME_ZONE = "Asia/Tokyo";
const MIDNIGHT = 24;

export type PayoutRule = {
	/** 翌月の何日に振り込むか */
	payoutDay: number;
	/** これに満たない報酬は、翌月へ繰り越す */
	minPayoutMinor: number;
	/** 振込手数料の見積もり（税込）。固定額と、銀行へ入金する額に対する率（1/10000） */
	payoutFeeFixedMinor: number;
	payoutFeeRateBp: number;
};
export type PayoutSplit = { feeMinor: number; netMinor: number };

const monthStart = (date: string, offset: number) => {
	const [year, month] = date.split("-").map(Number);
	return new Date(Date.UTC(year!, month! - 1 + offset, 1)).toISOString().slice(0, 10);
};
const todayOf = (now: Date) => toServiceTime(now, PAYOUT_TIME_ZONE, MIDNIGHT).serviceDate;

/** いま振込の対象になる月（前月）の初日と、締めた瞬間 */
export function payoutPeriod(now: Date): { periodStart: string; closesAt: Date } {
	const today = todayOf(now);
	return { periodStart: monthStart(today, -1), closesAt: toInstant(monthStart(today, 0), 0, PAYOUT_TIME_ZONE) };
}

/** 振込の予定日。締めた月（`periodStart`）を省くと、今月に確定する分の日になる */
export function payoutDate(now: Date, payoutDay: number, periodStart = todayOf(now)): string {
	return `${monthStart(periodStart, 1).slice(0, 8)}${String(payoutDay).padStart(2, "0")}`;
}

/**
 * 報酬から振込手数料を引いた、銀行へ入金する額。最低額に満たないとき・引くと残らないときは null（翌月へ繰り越す）。
 * 率は入金する額に掛かるので、割り戻して求める。
 */
export function payoutSplit(grossMinor: number, rule: Omit<PayoutRule, "payoutDay">): PayoutSplit | null {
	const { minPayoutMinor, payoutFeeFixedMinor, payoutFeeRateBp } = rule;
	const rest = grossMinor - payoutFeeFixedMinor;
	if (grossMinor < minPayoutMinor || rest <= 0) return null;
	const netMinor = mulDiv([rest, 10_000], 10_000 + payoutFeeRateBp);
	return netMinor > 0 ? { feeMinor: grossMinor - netMinor, netMinor } : null;
}
