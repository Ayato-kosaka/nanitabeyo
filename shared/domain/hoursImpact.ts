import type { CalendarOverride, HolidayRule } from "./availability";
import { hoursOnDate, type WeekHours } from "./storeHours";
import { TIME_SLOT_WINDOWS, type TimeSlot } from "../utils/timeSlot";

const DAY = 24 * 60;
const isUnknown = (week: WeekHours) => week.every((slots) => slots.length === 0);

/** その曜日の営業が、一般向けの検索の時間帯に重なるか。検索と同じ区切り（timeSlot.ts）を使う */
const isListed = (week: WeekHours, day: number, slot: TimeSlot) => {
	const window = TIME_SLOT_WINDOWS.find((item) => item.slot === slot)!;
	const end = window.endMinutesExclusive + (window.endMinutesExclusive <= window.startMinutes ? DAY : 0);
	return week[day]!.some(({ openMinute, closeMinute }) => openMinute < end && window.startMinutes < closeMinute);
};

export type SlotDays = { slot: TimeSlot; days: readonly number[] };
export type SearchChange = { hidden: readonly SlotDays[]; shown: readonly SlotDays[] };

/**
 * 営業時間を変えると、時間帯を指定した検索のどこから消え、どこに現れるか。
 * 検索は、営業時間が未登録の店舗を除外しない。登録の前後どちらかが未登録なら、比べられないので空を返す。
 */
export function searchChanges(before: WeekHours, after: WeekHours): SearchChange {
	if (isUnknown(before) || isUnknown(after)) return { hidden: [], shown: [] };
	const pick = (from: WeekHours, to: WeekHours) =>
		TIME_SLOT_WINDOWS.flatMap(({ slot }) => {
			// 月曜から数える
			const days = [1, 2, 3, 4, 5, 6, 0].filter((day) => isListed(from, day, slot) && !isListed(to, day, slot));
			return days.length > 0 ? [{ slot, days }] : [];
		});
	return { hidden: pick(before, after), shown: pick(after, before) };
}

type Hours = { week: WeekHours; holidayRule: HolidayRule };
/**
 * 変更によって営業時間外になる予約か。もともと時間外に受けた予約と、
 * 特別営業日・臨時休業日の予約（曜日ごとの時間に左右されない）は数えない。
 */
export function becomesOutside(
	reservation: { serviceDate: string; startMinute: number },
	before: Hours,
	after: Hours,
	overrides: readonly CalendarOverride[],
): boolean {
	const isInside = ({ week, holidayRule }: Hours) =>
		hoursOnDate(reservation.serviceDate, week, overrides, holidayRule).some(
			({ openMinute, closeMinute }) => openMinute <= reservation.startMinute && reservation.startMinute < closeMinute,
		);
	return isInside(before) && !isInside(after);
}
