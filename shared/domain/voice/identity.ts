/**
 * #2194 同じ人か・同じ予約かの判定。
 *
 * 【設計】
 * - 発信者の番号は偽装できる。番号が合っていても、日付・時刻・名字のどれかを客の口から言ってもらう。
 *   番号が違うときは «予約番号»、または «番号の全桁 + 日付 + 名字» がそろったときだけ本人とみなす。
 * - ここの答えは «合う・合わない» だけ。どこが違ったかを客に言うと、外から予約を探れてしまう。
 */
import { isSameSurname } from "./surnames";
import type { IdentityEvidence, LedgerBooking } from "./types";

export const MAX_IDENTITY_FAILURES = 3;

export const NO_EVIDENCE: IdentityEvidence = {
	code: null,
	phoneE164: null,
	serviceDate: null,
	isDayOnly: false,
	minutes: [],
	guestName: null,
};

export type IdentityGap = "phone" | "date" | "name" | "date_or_name";

/**
 * 予約を探す前に、まだ聞けていないもの。空なら探せる。
 * 客の言ったことだけで決まるので、足りないものをそのまま聞いても、予約の中身は漏れない。
 * そろう前に探すと «外れ» と数えてしまい、少しずつ話す人が 3 回で締め出される。
 */
export function identityGaps(evidence: IdentityEvidence, callerPhoneE164: string | null): readonly IdentityGap[] {
	if (evidence.code !== null) return [];
	const isByCaller = callerPhoneE164 !== null && (evidence.phoneE164 ?? callerPhoneE164) === callerPhoneE164;
	if (isByCaller) {
		const hasAny = evidence.serviceDate !== null || evidence.minutes.length > 0 || evidence.guestName !== null;
		return hasAny ? [] : ["date_or_name"];
	}
	const gaps: IdentityGap[] = [];
	if (evidence.phoneE164 === null) gaps.push("phone");
	if (evidence.serviceDate === null) gaps.push("date");
	if (evidence.guestName === null) gaps.push("name");
	return gaps;
}

export function isOwnBooking(
	booking: LedgerBooking,
	evidence: IdentityEvidence,
	callerPhoneE164: string | null,
): boolean {
	const isByCaller = callerPhoneE164 !== null && callerPhoneE164 === booking.guestPhoneE164;
	// 月を言わない «27 日» は、番号が合っている人のときだけ、ほかの月の 27 日とも合わせる
	const isDateRight =
		evidence.serviceDate === booking.serviceDate ||
		(isByCaller && evidence.isDayOnly && evidence.serviceDate?.slice(8) === booking.serviceDate.slice(8));
	const isTimeRight = evidence.minutes.includes(booking.minute);
	const isNameRight =
		evidence.guestName !== null && booking.guestName !== null && isSameSurname(evidence.guestName, booking.guestName);
	// 言った日付や時刻が違うなら、ほかが合っていてもその予約ではない
	if (evidence.serviceDate !== null && !isDateRight) return false;
	if (evidence.minutes.length > 0 && !isTimeRight) return false;
	if (evidence.code !== null) return evidence.code.toUpperCase() === booking.code.toUpperCase();
	if (isByCaller) return isDateRight || isTimeRight || isNameRight;
	return evidence.phoneE164 === booking.guestPhoneE164 && isDateRight && isNameRight;
}

/**
 * 同じ人・同じ時刻の予約を見つける鍵。
 * ⚠️ 電話番号が入る。ログに出さず、保存もしない（比べるときに作る）
 */
export function sameVisitKey(storeId: string, phoneE164: string, serviceDate: string, minute: number): string {
	return `${storeId}|${phoneE164}|${serviceDate}|${minute}`;
}

/** 同じ人の、同じ日の予約。same_time は «ほぼ確実に二重»、same_day は «追加か変更か聞く» */
export function findSameVisit<T extends { guestPhoneE164: string; serviceDate: string; minute: number }>(
	bookings: readonly T[],
	visit: { storeId: string; guestPhoneE164: string; serviceDate: string; minute: number },
): { kind: "same_time" | "same_day"; booking: T } | null {
	const key = sameVisitKey(visit.storeId, visit.guestPhoneE164, visit.serviceDate, visit.minute);
	const sameDay = bookings.filter(
		(b) => b.guestPhoneE164 === visit.guestPhoneE164 && b.serviceDate === visit.serviceDate,
	);
	const sameTime = sameDay.find((b) => sameVisitKey(visit.storeId, b.guestPhoneE164, b.serviceDate, b.minute) === key);
	if (sameTime) return { kind: "same_time", booking: sameTime };
	return sameDay[0] ? { kind: "same_day", booking: sameDay[0] } : null;
}

/** 確定の要求が 2 回届いても 1 件にする鍵。復唱 1 回につき 1 つ */
export function voiceIdempotencyKey(callId: string, readbackId: string): string {
	return `voice:${callId}:${readbackId}`;
}
