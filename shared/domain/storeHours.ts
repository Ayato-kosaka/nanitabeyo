/**
 * #2194 店の営業時間の形と、そこから作るもの（店ページに出す時間・ネット受付の時間帯・休みの日の時間）。
 *
 * 【設計】
 * - 時刻は «0:00 からの分» で持つ。翌 1:00 は 1500。店が 25:00 と打っても 1:00 と打っても同じ値になる。
 * - 休みの日の時間は «入れた休み» と «祝日の扱い» と «ふだんの時間» の 3 つから毎回計算し直す。
 *   保存のたびに差分を当てると、ふだんの時間を直した後に古い時短が残る。
 * - 画面の確かめ・API の検査・保存の 3 か所が同じ関数を使う。
 */
import type { CalendarOverride, HolidayRule } from "./availability";
import { japaneseHolidayName } from "./holidays";
import { addDays, dayOfWeek } from "./serviceDate";

const DAY = 1440;
/** 深夜は翌 5 時まで */
export const LATEST_CLOSE_MINUTE = 29 * 60;
export const MAX_SLOTS_PER_DAY = 3;

export type HoursSlot = { openMinute: number; closeMinute: number };
/** 添字は曜日（0 = 日曜）。空の配列は定休日 */
export type WeekHours = readonly (readonly HoursSlot[])[];

export type HoursProblem = "close_before_open" | "too_late" | "overlap" | "too_many" | "overlaps_previous_night";
export type HoursIssue = { day: number; slot: number; problem: HoursProblem };

export const emptyWeek = (): HoursSlot[][] => Array.from({ length: 7 }, () => []);

const byOpen = (a: HoursSlot, b: HoursSlot) => a.openMinute - b.openMinute;
export const sortSlots = (slots: readonly HoursSlot[]): HoursSlot[] => [...slots].sort(byOpen);

/** 直す所。空なら保存できる */
export function findHoursIssues(week: WeekHours): HoursIssue[] {
	const issues: HoursIssue[] = [];
	week.forEach((slots, day) => {
		if (slots.length > MAX_SLOTS_PER_DAY) issues.push({ day, slot: MAX_SLOTS_PER_DAY, problem: "too_many" });
		slots.forEach((slot, index) => {
			const problem = problemOf(slot, slots, index);
			if (problem) issues.push({ day, slot: index, problem });
		});
		// 前の日の深夜営業が、この日の開店より後まで続いている
		const lateUntil = Math.max(0, ...week[(day + 6) % 7]!.map((slot) => slot.closeMinute - DAY));
		const first = slots.findIndex((slot) => slot.openMinute < lateUntil);
		if (first >= 0) issues.push({ day, slot: first, problem: "overlaps_previous_night" });
	});
	return issues;
}
function problemOf(slot: HoursSlot, slots: readonly HoursSlot[], index: number): HoursProblem | null {
	if (slot.closeMinute <= slot.openMinute || slot.openMinute < 0 || slot.openMinute >= DAY) return "close_before_open";
	if (slot.closeMinute > LATEST_CLOSE_MINUTE || slot.closeMinute - slot.openMinute > DAY) return "too_late";
	const isOverlapping = slots.some(
		(other, at) => at < index && slot.openMinute < other.closeMinute && other.openMinute < slot.closeMinute,
	);
	return isOverlapping ? "overlap" : null;
}

/**
 * 閉店の時刻を、開店より後の値にそろえる。17:00 開店で «1:00» と選んだ人は、翌 1:00 のこと。
 */
export function normalizeClose(openMinute: number, closeMinute: number): number {
	const close = closeMinute % DAY;
	return close <= openMinute ? close + DAY : close;
}

const pad = (value: number) => String(value).padStart(2, "0");
/** 25:00 → «翌 1:00»。24:00 はそのまま読める */
export function formatClock(minute: number): string {
	return minute > DAY
		? `翌 ${Math.floor((minute - DAY) / 60)}:${pad(minute % 60)}`
		: `${Math.floor(minute / 60)}:${pad(minute % 60)}`;
}
export const formatSlot = (slot: HoursSlot): string =>
	`${formatClock(slot.openMinute)}〜${formatClock(slot.closeMinute)}`;

// ---- 店舗マスターの行（1 日を HH:MM の 2 つで持つ） ----

export type HoursTimes = { opensAt: string; closesAt: string; crossesMidnight: boolean };
const toTime = (minute: number) => `${pad(Math.floor((minute % DAY) / 60))}:${pad(minute % 60)}`;
export function toTimes(slot: HoursSlot): HoursTimes {
	const opensAt = toTime(slot.openMinute);
	const closesAt = toTime(slot.closeMinute);
	return { opensAt, closesAt, crossesMidnight: closesAt <= opensAt };
}
export function fromTimes(openMinute: number, closeMinute: number): HoursSlot {
	return { openMinute, closeMinute: closeMinute <= openMinute ? closeMinute + DAY : closeMinute };
}

// ---- 休みの日・特別な日・祝日 ----

const minus = (slots: readonly HoursSlot[], from: number, to: number): HoursSlot[] =>
	slots.flatMap((slot) =>
		[
			{ openMinute: slot.openMinute, closeMinute: Math.min(slot.closeMinute, from) },
			{ openMinute: Math.max(slot.openMinute, to), closeMinute: slot.closeMinute },
		].filter((part) => part.openMinute < part.closeMinute),
	);

/** その日に実際に開いている時間。空なら休み */
export function hoursOnDate(
	date: string,
	week: WeekHours,
	overrides: readonly CalendarOverride[],
	holidayRule: HolidayRule,
): HoursSlot[] {
	if (overrides.some((item) => item.kind === "closed" && item.startMinute === null)) return [];
	const isHoliday = japaneseHolidayName(date) !== null;
	const special = overrides.flatMap((item) =>
		item.kind === "special_hours" && item.startMinute !== null && item.endMinute !== null
			? [{ openMinute: item.startMinute, closeMinute: item.endMinute }]
			: [],
	);
	const usual =
		special.length > 0
			? special
			: isHoliday && holidayRule === "closed"
				? []
				: week[isHoliday && holidayRule === "as_sunday" ? 0 : dayOfWeek(date)]!;
	const closures = overrides.flatMap((item) =>
		item.kind === "closed" && item.startMinute !== null && item.endMinute !== null
			? [{ from: item.startMinute, to: item.endMinute }]
			: [],
	);
	return sortSlots(closures.reduce((slots, { from, to }) => minus(slots, from, to), [...usual]));
}

export type HoursException = { date: string; slots: readonly HoursSlot[] };
const isSame = (a: readonly HoursSlot[], b: readonly HoursSlot[]) =>
	a.length === b.length &&
	a.every((slot, i) => slot.openMinute === b[i]!.openMinute && slot.closeMinute === b[i]!.closeMinute);

/** ふだんの曜日の時間と違う日だけ。`days` 日先まで */
export function hoursExceptions(input: {
	from: string;
	days: number;
	week: WeekHours;
	overrides: readonly (CalendarOverride & { serviceDate: string })[];
	holidayRule: HolidayRule;
}): HoursException[] {
	const byDate = new Map<string, CalendarOverride[]>();
	for (const item of input.overrides) byDate.set(item.serviceDate, [...(byDate.get(item.serviceDate) ?? []), item]);
	const found: HoursException[] = [];
	// ふだんの時間がまだ分からない店では、休みが «ふだんと同じ空» に見えてしまう
	const isUnknownWeek = input.week.every((slots) => slots.length === 0);
	const isDayOff = (item: CalendarOverride) => item.kind === "closed" && item.startMinute === null;
	for (let index = 0; index <= input.days; index++) {
		const date = addDays(input.from, index);
		const overrides = byDate.get(date) ?? [];
		if (overrides.length === 0 && japaneseHolidayName(date) === null) continue;
		const slots = hoursOnDate(date, input.week, overrides, input.holidayRule);
		const isChanged = !isSame(slots, sortSlots(input.week[dayOfWeek(date)]!));
		if (isChanged || (isUnknownWeek && overrides.some(isDayOff))) found.push({ date, slots });
	}
	return found;
}

// ---- ネット受付の時間帯 ----

export type ReceptionPeriod = {
	name: string;
	daysOfWeek: number[];
	startMinute: number;
	endMinute: number;
	lastEntryMinute: number;
};
const labelOf = (slot: HoursSlot) => (slot.openMinute < 15 * 60 ? (slot.closeMinute <= 18 * 60 ? "昼" : "通し") : "夜");
const WEEKDAYS = "日月火水木金土";

/**
 * 営業時間から、予約を受ける時間帯を作る（«ネット受付も同じにする»）。
 * 同じ時間の曜日を 1 つにまとめる。最後の入店は、閉店の `lastEntryMinutesBefore` 分前。
 */
export function receptionPeriodsOf(week: WeekHours, lastEntryMinutesBefore: number): ReceptionPeriod[] {
	const groups = new Map<string, HoursSlot & { days: number[] }>();
	week.forEach((slots, day) => {
		for (const slot of slots) {
			const key = `${slot.openMinute}-${slot.closeMinute}`;
			const group = groups.get(key) ?? { ...slot, days: [] };
			group.days.push(day);
			groups.set(key, group);
		}
	});
	const ordered = [...groups.values()].sort((a, b) => a.openMinute - b.openMinute || a.closeMinute - b.closeMinute);
	return ordered.map((group) => {
		const label = labelOf(group);
		const isRepeated = ordered.filter((other) => labelOf(other) === label).length > 1;
		return {
			name: isRepeated ? `${label}（${group.days.map((day) => WEEKDAYS[day]).join("・")}）` : label,
			daysOfWeek: group.days,
			startMinute: group.openMinute,
			endMinute: group.closeMinute,
			lastEntryMinute: Math.max(group.openMinute, group.closeMinute - lastEntryMinutesBefore),
		};
	});
}

const periodKey = (period: Omit<ReceptionPeriod, "name">) =>
	[
		[...period.daysOfWeek].sort((a, b) => a - b).join(","),
		period.startMinute,
		period.endMinute,
		period.lastEntryMinute,
	].join("|");
/** ネット受付が営業時間のとおりか（名前の違いは見ない） */
export function isReceptionSame(
	periods: readonly Omit<ReceptionPeriod, "name">[],
	week: WeekHours,
	lastEntryMinutesBefore: number,
): boolean {
	const expected = receptionPeriodsOf(week, lastEntryMinutesBefore).map(periodKey).sort();
	const actual = periods.map(periodKey).sort();
	return expected.length === actual.length && expected.every((key, index) => key === actual[index]);
}
