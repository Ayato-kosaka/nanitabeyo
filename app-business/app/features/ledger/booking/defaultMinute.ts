import { minuteOf } from "@shared/domain/ledger/select";
import type { LedgerState } from "@shared/domain/ledger/types";
import { daySlots, queryOf } from "./placement";

/** 最初に入れておく時刻。今日ならいまから、ほかの日ならその日の最後の営業（多くは夜）の始まりから見て、最初に入る時刻 */
export function defaultMinute(state: LedgerState, nowMs: number, isToday: boolean, partySize: number): number {
	const from = earliestMinute(state, nowMs, isToday);
	const query = queryOf({ partySize, seatTypeId: null, courses: [], durationMinutes: null }, nowMs);
	const { slots } = daySlots(state, query);
	return slots.find((slot) => slot.isAvailable && slot.minute >= from)?.minute ?? from;
}

function earliestMinute(state: LedgerState, nowMs: number, isToday: boolean): number {
	const step = state.settings.slotMinutes;
	const weekday = new Date(`${state.serviceDate}T00:00:00Z`).getUTCDay();
	const starts = state.periods
		.filter((period) => period.daysOfWeek.includes(weekday))
		.map((period) => period.startMinute);
	const start = starts.length > 0 ? Math.max(...starts) : 18 * 60;
	if (!isToday) return start;
	return Math.max(Math.min(...starts, start), Math.ceil(minuteOf(state, nowMs) / step) * step);
}
