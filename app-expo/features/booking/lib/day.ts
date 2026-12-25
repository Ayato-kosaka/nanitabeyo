import { addDays, dayOfWeek } from "@shared/domain/serviceDate";
import type { DayState } from "@/features/booking/hooks/useDayStates";
import i18n from "@/lib/i18n";

const NOTES: Partial<Record<DayState, string>> = {
	few: "dayFew",
	full: "dayFull",
	closed: "dayClosed",
	not_open: "dayNotOpen",
};
/** 日付に添える 1 語（「残りわずか」など）。空きのある日には何も付けない */
export const dayNoteOf = (state: DayState | undefined): string =>
	state && NOTES[state] ? i18n.t(`Booking.${NOTES[state]}`) : "";
export const isClosedDay = (state: DayState | undefined): boolean => state === "closed" || state === "not_open";

const WEEK = 7;
/** その月（`2027-01`）の日を、日曜始まりの 7 列に置く。月の外は null */
export function weeksOf(month: string): (string | null)[][] {
	const cells: (string | null)[] = Array.from({ length: dayOfWeek(`${month}-01`) }, () => null);
	for (let date = `${month}-01`; date.startsWith(month); date = addDays(date, 1)) cells.push(date);
	while (cells.length % WEEK > 0) cells.push(null);
	return Array.from({ length: cells.length / WEEK }, (_, row) => cells.slice(row * WEEK, (row + 1) * WEEK));
}
