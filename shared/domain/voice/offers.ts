/**
 * #2194 満席のときに挙げる代わりの枠（最大 3 つ）。
 *
 * 【設計】並べ方を台帳の側（模擬・API）に 1 つずつ書くと、試したときと本番で勧める枠が変わる。
 * 空いている枠を全部渡せば、どちらも同じ 3 つになる。順番は «同じ日の前後 2 時間 → 同じ時刻の別の席 →
 * 前後の日»。前と後ろを 1 つずつ先に挙げる（遅い時刻ばかり 3 つ並べない）。
 */
import type { SlotOffer } from "./types";

const NEAR_MINUTES = 120;
export const MAX_OFFERS = 3;

const dayDistance = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

/** open は受けられる枠だけ。asked と同じ枠は入れない */
export function pickAlternatives(asked: SlotOffer, open: readonly SlotOffer[], max = MAX_OFFERS): SlotOffer[] {
	const gap = (offer: SlotOffer) => Math.abs(offer.minute - asked.minute);
	const nearest = (offers: SlotOffer[]) => offers.sort((a, b) => gap(a) - gap(b) || a.minute - b.minute);
	const sameDay = open.filter((offer) => offer.serviceDate === asked.serviceDate);
	const sameSeat = nearest(sameDay.filter((o) => o.seatTypeId === asked.seatTypeId && gap(o) <= NEAR_MINUTES));
	const otherSeat = nearest(sameDay.filter((o) => o.seatTypeId !== asked.seatTypeId && gap(o) <= NEAR_MINUTES));
	const otherDays = open
		.filter((o) => o.serviceDate !== asked.serviceDate && o.seatTypeId === asked.seatTypeId && gap(o) <= NEAR_MINUTES)
		.sort(
			(a, b) =>
				dayDistance(a.serviceDate, asked.serviceDate) - dayDistance(b.serviceDate, asked.serviceDate) ||
				gap(a) - gap(b) ||
				(a.serviceDate < b.serviceDate ? -1 : 1),
		);
	const firstPerDay = otherDays.filter(
		(o, i) => otherDays.findIndex((other) => other.serviceDate === o.serviceDate) === i,
	);
	const before = sameSeat.find((o) => o.minute < asked.minute);
	const after = sameSeat.find((o) => o.minute > asked.minute);

	const picked: SlotOffer[] = [];
	for (const offer of [before, after, otherSeat[0], ...firstPerDay, ...sameSeat, ...otherSeat]) {
		if (!offer || picked.length >= max) continue;
		const isTaken = picked.some(
			(p) => p.serviceDate === offer.serviceDate && p.minute === offer.minute && p.seatTypeId === offer.seatTypeId,
		);
		if (!isTaken) picked.push(offer);
	}
	// 読み上げる順は、頼まれた日が先。その中では日付・時刻の早いほうから
	const isOtherDay = (offer: SlotOffer) => Number(offer.serviceDate !== asked.serviceDate);
	return picked.sort(
		(a, b) => isOtherDay(a) - isOtherDay(b) || a.serviceDate.localeCompare(b.serviceDate) || a.minute - b.minute,
	);
}
