import test from "node:test";
import assert from "node:assert/strict";
import {
	emptyWeek,
	findHoursIssues,
	formatClock,
	formatSlot,
	fromTimes,
	hoursExceptions,
	hoursOnDate,
	isReceptionSame,
	normalizeClose,
	receptionPeriodsOf,
	toTimes,
	type HoursSlot,
} from "../storeHours";

const slot = (openMinute: number, closeMinute: number): HoursSlot => ({ openMinute, closeMinute });
const LUNCH = slot(690, 870);
const DINNER = slot(1050, 1500);
/** 日曜は昼だけ、月曜は休み、火〜土は昼と夜（翌 1:00 まで） */
const week = emptyWeek().map((_, day) => (day === 1 ? [] : day === 0 ? [LUNCH] : [LUNCH, DINNER]));

test("25:00 と 1:00 は同じ値になり «翌 1:00» と読める", () => {
	assert.equal(normalizeClose(1050, 60), 1500);
	assert.equal(normalizeClose(1050, 1500), 1500);
	assert.equal(normalizeClose(1050, 0), 1440);
	assert.equal(formatClock(1500), "翌 1:00");
	assert.equal(formatClock(1440), "24:00");
	assert.equal(formatSlot(DINNER), "17:30〜翌 1:00");
});

test("店舗マスターの行へ写して、読み戻すと同じになる", () => {
	assert.deepEqual(toTimes(DINNER), { opensAt: "17:30", closesAt: "01:00", crossesMidnight: true });
	assert.deepEqual(toTimes(slot(1020, 1440)), { opensAt: "17:00", closesAt: "00:00", crossesMidnight: true });
	assert.deepEqual(fromTimes(1050, 60), DINNER);
	assert.deepEqual(fromTimes(690, 870), LUNCH);
});

test("直す所を、曜日とコマで返す", () => {
	assert.deepEqual(findHoursIssues(week), []);
	const withDay = (day: number, slots: HoursSlot[]) => week.map((slots0, index) => (index === day ? slots : slots0));
	assert.deepEqual(findHoursIssues(withDay(3, [LUNCH, slot(840, 1200)])), [{ day: 3, slot: 1, problem: "overlap" }]);
	assert.deepEqual(findHoursIssues(withDay(3, [slot(600, 600)])), [{ day: 3, slot: 0, problem: "close_before_open" }]);
	assert.deepEqual(findHoursIssues(withDay(3, [slot(1080, 1800)])), [{ day: 3, slot: 0, problem: "too_late" }]);
	// 土曜は翌 1:00 まで。日曜を 0:30 に開けると重なる
	assert.deepEqual(findHoursIssues(withDay(0, [slot(30, 300)])), [
		{ day: 0, slot: 0, problem: "overlaps_previous_night" },
	]);
});

test("その日の時間: 休み・一部の休み・特別営業・祝日", () => {
	const closed = { kind: "closed" as const, startMinute: null, endMinute: null };
	// 2026-05-06 は水曜で振替休日
	assert.deepEqual(hoursOnDate("2026-05-06", week, [], "as_weekday"), [LUNCH, DINNER]);
	assert.deepEqual(hoursOnDate("2026-05-06", week, [], "as_sunday"), [LUNCH]);
	assert.deepEqual(hoursOnDate("2026-05-06", week, [], "closed"), []);
	const special = { kind: "special_hours" as const, startMinute: 600, endMinute: 900 };
	assert.deepEqual(hoursOnDate("2026-05-06", week, [special], "closed"), [slot(600, 900)]);
	assert.deepEqual(hoursOnDate("2026-05-06", week, [special, closed], "closed"), []);
	const evening = { kind: "closed" as const, startMinute: 1200, endMinute: 1500 };
	assert.deepEqual(hoursOnDate("2026-05-07", week, [evening], "as_weekday"), [LUNCH, slot(1050, 1200)]);
	// ネット受付を止めただけなら、店は開いている
	const webStop = { kind: "web_stop" as const, startMinute: null, endMinute: null };
	assert.deepEqual(hoursOnDate("2026-05-07", week, [webStop], "as_weekday"), [LUNCH, DINNER]);
});

test("ふだんと違う日だけを写す", () => {
	const found = hoursExceptions({
		from: "2026-05-01",
		days: 10,
		week,
		holidayRule: "as_sunday",
		overrides: [
			{ serviceDate: "2026-05-08", kind: "closed", startMinute: null, endMinute: null },
			// ふだんと同じ時間を «特別営業» で入れても、違う日にはならない
			{ serviceDate: "2026-05-10", kind: "special_hours", startMinute: 690, endMinute: 870 },
		],
	});
	assert.deepEqual(found, [
		{ date: "2026-05-04", slots: [LUNCH] },
		{ date: "2026-05-05", slots: [LUNCH] },
		{ date: "2026-05-06", slots: [LUNCH] },
		{ date: "2026-05-08", slots: [] },
	]);
});

test("ふだんの時間がまだ分からない店でも、入れた休みは写す", () => {
	const day = { serviceDate: "2026-05-08", kind: "closed" as const, startMinute: null, endMinute: null };
	const found = hoursExceptions({
		from: "2026-05-01",
		days: 10,
		week: Array.from({ length: 7 }, () => []),
		holidayRule: "as_weekday",
		overrides: [day, { ...day, serviceDate: "2026-05-09", startMinute: 1200, endMinute: 1500 }],
	});
	assert.deepEqual(found, [{ date: "2026-05-08", slots: [] }]);
});

test("ネット受付の時間帯を営業時間から作り、同じかどうかを読み戻せる", () => {
	const periods = receptionPeriodsOf(week, 90);
	assert.deepEqual(periods, [
		{ name: "昼", daysOfWeek: [0, 2, 3, 4, 5, 6], startMinute: 690, endMinute: 870, lastEntryMinute: 780 },
		{ name: "夜", daysOfWeek: [2, 3, 4, 5, 6], startMinute: 1050, endMinute: 1500, lastEntryMinute: 1410 },
	]);
	assert.equal(isReceptionSame(periods, week, 90), true);
	assert.equal(isReceptionSame(periods, week, 60), false);
	assert.equal(isReceptionSame(periods.slice(1), week, 90), false);
	const shifted = week.map((slots, day) => (day === 5 || day === 6 ? [LUNCH, slot(1020, 1440)] : slots));
	assert.deepEqual(
		receptionPeriodsOf(shifted, 90).map((period) => period.name),
		["昼", "夜（金・土）", "夜（火・水・木）"],
	);
});
