import test from "node:test";
import assert from "node:assert/strict";
import {
	findSlots,
	nearestAvailable,
	resolveDurationMinutes,
	type AvailabilityQuery,
	type AvailabilityRules,
	type CalendarOverride,
} from "../availability";
import { SeatingPlan, type SeatingBooking } from "../seating";
import { formatMinute, toInstant } from "../serviceDate";

const DATE = "2026-12-25"; // 金曜
const at = (minute: number, date = DATE) => toInstant(date, minute, "Asia/Tokyo").getTime();

const rules: AvailabilityRules = {
	timeZone: "Asia/Tokyo",
	slotMinutes: 30,
	defaultDurationMinutes: 120,
	turnoverMinutes: 0,
	webEnabled: true,
	webPausedUntilMs: null,
	webMinParty: 1,
	webMaxParty: 8,
	webLeadMinutes: 60,
	webMaxDaysAhead: 60,
	arrivalMaxGroups: null,
	arrivalMaxCovers: null,
	periods: [
		{
			id: "dinner",
			name: "ディナー",
			daysOfWeek: [4, 5, 6],
			startMinute: 18 * 60,
			endMinute: 25 * 60,
			lastEntryMinute: 20 * 60,
			isWebOpen: true,
		},
	],
	durationRules: [],
};
const query: AvailabilityQuery = {
	serviceDate: DATE,
	partySize: 2,
	seatTypeId: null,
	channel: "web",
	nowMs: at(12 * 60),
	today: DATE,
};
const plan = (bookings: SeatingBooking[] = []) =>
	new SeatingPlan({
		tables: [
			{ id: "T1", seatTypeId: "table", minParty: 1, maxParty: 2, priority: 1, isShared: false },
			{ id: "T2", seatTypeId: "table", minParty: 1, maxParty: 4, priority: 1, isShared: false },
		],
		bookings,
	});
const day = (
	extra: {
		bookings?: SeatingBooking[];
		overrides?: CalendarOverride[];
		arrivals?: { startMs: number; partySize: number }[];
	} = {},
) => ({
	plan: plan(extra.bookings),
	overrides: extra.overrides ?? [],
	arrivals: extra.arrivals ?? [],
});
const open = (result: ReturnType<typeof findSlots>) =>
	result.slots.filter((s) => s.isAvailable).map((s) => formatMinute(s.minute));

test("最終入店までの 30 分ごとが空く。営業していない曜日は無し", () => {
	assert.deepEqual(open(findSlots(rules, query, day())), ["18:00", "18:30", "19:00", "19:30", "20:00"]);
	const monday = findSlots(rules, { ...query, serviceDate: "2026-12-28" }, day());
	assert.deepEqual(monday, { slots: [], dayReason: "closed_day" });
});

test("締切・人数・先の日付・停止は、理由つきで断る", () => {
	const late = findSlots(rules, { ...query, nowMs: at(18 * 60) }, day());
	assert.deepEqual(open(late), ["19:00", "19:30", "20:00"]);
	assert.equal(late.slots[0].reason, "too_late");
	assert.equal(findSlots(rules, { ...query, partySize: 9 }, day()).dayReason, "party_out_of_range");
	assert.equal(findSlots(rules, { ...query, serviceDate: "2027-03-05" }, day()).dayReason, "too_far");
	assert.equal(findSlots({ ...rules, webEnabled: false }, query, day()).dayReason, "web_closed");
	assert.equal(findSlots({ ...rules, webPausedUntilMs: at(13 * 60) }, query, day()).dayReason, "web_closed");
	assert.deepEqual(open(findSlots({ ...rules, webPausedUntilMs: at(11 * 60) }, query, day())).length, 5);
});

test("臨時休業・ネットだけ停止・特別営業", () => {
	const closed = day({ overrides: [{ kind: "closed", startMinute: null, endMinute: null }] });
	assert.equal(findSlots(rules, query, closed).dayReason, "closed_day");
	const stopped = day({ overrides: [{ kind: "web_stop", startMinute: 18 * 60, endMinute: 19 * 60 }] });
	assert.deepEqual(open(findSlots(rules, query, stopped)), ["19:00", "19:30", "20:00"]);
	// 店の人は、ネットを止めた時間にも入れられる
	assert.equal(open(findSlots(rules, { ...query, channel: "staff" }, stopped)).length, 5);
	// 最後の入店は、ふだんと同じく閉店の 5 時間前まで
	const special = day({ overrides: [{ kind: "special_hours", startMinute: 12 * 60 + 30, endMinute: 18 * 60 + 30 }] });
	assert.deepEqual(open(findSlots(rules, query, special)), ["13:00", "13:30"]);
});

test("席の種類だけネットを止める: その種類は売らず、ほかの種類は売る。店の人は入れられる", () => {
	const tables = [
		{ id: "T1", seatTypeId: "table", minParty: 1, maxParty: 4, priority: 1, isShared: false },
		{ id: "R1", seatTypeId: "room", minParty: 1, maxParty: 4, priority: 2, isShared: false },
	];
	const stopRoom = { kind: "web_stop", startMinute: 18 * 60, endMinute: 19 * 60, seatTypeId: "room" } as const;
	const full = [
		{
			id: "a",
			partySize: 2,
			startMs: at(18 * 60),
			endMs: at(23 * 60),
			tableIds: ["T1"],
			seatTypeId: null,
			isFixed: true,
		},
	];
	const slotsOf = (bookings: SeatingBooking[], extra: Partial<AvailabilityQuery> = {}) =>
		findSlots(
			rules,
			{ ...query, ...extra },
			{ ...day({ overrides: [stopRoom] }), plan: new SeatingPlan({ tables, bookings }) },
		);
	assert.equal(open(slotsOf([])).length, 5);
	// テーブルが埋まっていて、個室を止めている間は売らない
	assert.deepEqual(open(slotsOf(full)), ["19:00", "19:30", "20:00"]);
	assert.equal(open(slotsOf(full, { channel: "staff" })).length, 5);
	const room = slotsOf([], { seatTypeId: "room" });
	assert.deepEqual([open(room), room.slots[0].reason], [["19:00", "19:30", "20:00"], "web_closed"]);
});

test("片付けの時間を挟むと、続けて入れられない", () => {
	const bookings: SeatingBooking[] = ["T1", "T2"].map((id) => ({
		id,
		partySize: 2,
		startMs: at(20 * 60),
		endMs: at(22 * 60),
		tableIds: [id],
		seatTypeId: null,
		isFixed: true,
	}));
	assert.deepEqual(open(findSlots(rules, query, day({ bookings }))), ["18:00"]);
	assert.deepEqual(open(findSlots({ ...rules, turnoverMinutes: 15 }, query, day({ bookings }))), []);
});

test("同じ時刻の上限。店の人だけは警告つきで超えられる", () => {
	const limited = { ...rules, arrivalMaxGroups: 1 };
	const busy = day({ arrivals: [{ startMs: at(19 * 60), partySize: 2 }] });
	assert.equal(findSlots(limited, query, busy).slots[2].reason, "arrival_limit");
	const staff = findSlots(limited, { ...query, channel: "staff" }, busy).slots[2];
	assert.deepEqual([staff.isAvailable, staff.canOverride, staff.tableIds.length], [false, true, 1]);
});

test("満席は店の人でも超えられない。近い時刻を返せる", () => {
	const bookings: SeatingBooking[] = ["T1", "T2"].map((id) => ({
		id,
		partySize: 2,
		startMs: at(17 * 60),
		endMs: at(19 * 60),
		tableIds: [id],
		seatTypeId: null,
		isFixed: true,
	}));
	const result = findSlots(rules, { ...query, channel: "staff" }, day({ bookings }));
	assert.deepEqual([result.slots[0].reason, result.slots[0].canOverride], ["full", false]);
	assert.deepEqual(
		nearestAvailable(result.slots, 18 * 60, 2).map((s) => formatMinute(s.minute)),
		["19:00", "19:30"],
	);
});

test("席の時間は コース → 時間帯の規則 → 人数の規則 → 既定 の順", () => {
	const withRules = {
		...rules,
		durationRules: [
			{ minParty: 1, maxParty: 2, servicePeriodId: null, durationMinutes: 90 },
			{ minParty: 1, maxParty: 4, servicePeriodId: "dinner", durationMinutes: 150 },
		],
	};
	assert.equal(resolveDurationMinutes(withRules, 2, "dinner"), 150);
	assert.equal(resolveDurationMinutes(withRules, 2, "lunch"), 90);
	assert.equal(resolveDurationMinutes(withRules, 6, "lunch"), 120);
	const course = {
		minParty: 2,
		maxParty: 4,
		durationMinutes: 180,
		leadMinutes: 24 * 60,
		availableFrom: null,
		availableUntil: "2026-12-31",
		servicePeriodIds: [],
		seatTypeIds: [],
	};
	assert.equal(resolveDurationMinutes(withRules, 2, "dinner", course), 180);
	// 前日までのコースは、当日のネット予約では選べない
	assert.deepEqual(open(findSlots(rules, { ...query, course }, day())), []);
	assert.equal(findSlots(rules, { ...query, partySize: 5, course }, day()).dayReason, "course_unavailable");
});
