import type { ReservationCreate } from "@shared/domain/ledger/commands";
import { minuteOf, slotsOf } from "@shared/domain/ledger/select";
import type { LedgerState } from "@shared/domain/ledger/types";
import { toInstant } from "@shared/domain/serviceDate";
import { toE164 } from "../../lib/phone";

/** 電話で読み上げても聞き違えない文字だけ（0/O・1/I/L・8/B・5/S・2/Z を外す） */
const CODE_LETTERS = "34679ACDEFGHJKMNPQRTUVWXY";
export function newReservationCode(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(6));
	return Array.from(bytes, (byte) => CODE_LETTERS[byte % CODE_LETTERS.length]).join("");
}

export type ReservationInput = {
	partySize: number;
	minute: number;
	/** null ならおまかせ（自動で配席する） */
	tableIds: readonly string[] | null;
	durationMinutes: number | null;
	name: string;
	phone: string;
	allergies: readonly string[];
	staffNote: string;
};

export function createCommandOf(
	state: LedgerState,
	input: ReservationInput,
	ids: { id: string; code: string },
): ReservationCreate {
	return {
		type: "reservation.create",
		...ids,
		source: "phone",
		startMs: toInstant(state.serviceDate, input.minute, state.timeZone).getTime(),
		partySize: input.partySize,
		durationMinutes: input.durationMinutes,
		tableIds: input.tableIds,
		details: {
			guestName: input.name.trim() || null,
			guestPhoneE164: toE164(input.phone),
			allergies: input.allergies,
			staffNote: input.staffNote.trim() || null,
		},
	};
}

/** 最初に入れておく時刻。今日ならいまから、ほかの日ならその日の最後の営業（多くは夜）の始まりから見て、最初に入る時刻 */
export function defaultMinute(state: LedgerState, nowMs: number, isToday: boolean, partySize: number): number {
	const from = earliestMinute(state, nowMs, isToday);
	const { slots } = slotsOf(state, { nowMs, channel: "staff", partySize });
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
