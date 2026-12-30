import { minuteOf } from "@shared/domain/ledger/select";
import type { LedgerState } from "@shared/domain/ledger/types";
import type { BookingDraft } from "./draft";
import { daySlots, queryOf, type AskOptions } from "./placement";

/** 最初に入れておく時刻。今日ならいまから、ほかの日ならその日の最後の営業（多くは夜）の始まりから見て、最初に入る時刻 */
export function defaultMinute(
	state: LedgerState,
	nowMs: number,
	isToday: boolean,
	draft: Pick<BookingDraft, "partySize" | "seatTypeId" | "courses" | "durationMinutes">,
	options?: AskOptions,
): number {
	const from = earliestMinute(state, nowMs, isToday);
	const { slots } = daySlots(state, queryOf(draft, nowMs, options));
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
