import test from "node:test";
import assert from "node:assert/strict";
import {
	findSlots,
	judgeStart,
	periodsFor,
	type AvailabilityCourse,
	type AvailabilityDay,
	type AvailabilityQuery,
	type AvailabilityRules,
	type Slot,
} from "../availability";
import { SeatingPlan, type SeatingBooking, type SeatingTable } from "../seating";
import { formatMinute, toInstant } from "../serviceDate";

const DATE = "2026-12-25"; // 金曜
const at = (minute: number, date = DATE) => toInstant(date, minute, "Asia/Tokyo").getTime();
const table = (id: string, minParty: number, maxParty: number, extra: Partial<SeatingTable> = {}): SeatingTable => ({
	id,
	seatTypeId: "table",
	minParty,
	maxParty,
	priority: 1,
	isShared: false,
	...extra,
});
const booking = (id: string, tableId: string, from: number, to: number, partySize = 2): SeatingBooking => ({
	id,
	partySize,
	startMs: at(from),
	endMs: at(to),
	tableIds: [tableId],
	seatTypeId: null,
	isFixed: true,
});

const rules: AvailabilityRules = {
	timeZone: "Asia/Tokyo",
	slotMinutes: 30,
	defaultDurationMinutes: 120,
	turnoverMinutes: 0,
	webEnabled: true,
	webPausedUntilMs: null,
	webMinParty: 1,
	webMaxParty: 40,
	webLeadMinutes: 60,
	webMaxDaysAhead: 60,
	arrivalMaxGroups: null,
	arrivalMaxCovers: null,
	periods: [
		{
			id: "dinner",
			name: "ディナー",
			daysOfWeek: [1, 2, 3, 4, 5, 6],
			startMinute: 17 * 60,
			endMinute: 23 * 60,
			lastEntryMinute: 21 * 60,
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
const day = (tables: SeatingTable[], bookings: SeatingBooking[] = [], extra: Partial<AvailabilityDay> = {}) => ({
	overrides: [],
	arrivals: bookings.map((b) => ({ startMs: b.startMs, partySize: b.partySize })),
	occupancy: bookings,
	plan: new SeatingPlan({ tables, bookings }),
	...extra,
});
const T4 = table("T4", 1, 4);
const T2 = table("T2", 1, 2);
const open = (slots: readonly Slot[]) => slots.filter((s) => s.isAvailable).map((s) => formatMinute(s.minute));
const reasonAt = (slots: readonly Slot[], minute: number) => slots.find((s) => s.minute === minute)?.reason;

const course = (extra: Partial<AvailabilityCourse> = {}): AvailabilityCourse => ({
	minParty: 1,
	maxParty: 20,
	durationMinutes: null,
	leadMinutes: 0,
	availableFrom: null,
	availableUntil: null,
	servicePeriodIds: [],
	seatTypeIds: [],
	...extra,
});

test("一斉スタート・2 部制の店は、決めた時刻だけに入れる。店の人はほかの時刻も警告つきで入れられる", () => {
	const twoTurns = {
		...rules,
		periods: [{ ...rules.periods[0], startMinutes: [20 * 60 + 15, 17 * 60 + 30, 22 * 60] }],
	};
	assert.deepEqual(open(findSlots(twoTurns, query, day([T4])).slots), ["17:30", "20:15"]);
	const web = judgeStart(twoTurns, query, day([T4]), 19 * 60);
	assert.deepEqual([web.isAvailable, web.reason, web.canOverride], [false, "outside_hours", false]);
	const staff = judgeStart(twoTurns, { ...query, channel: "staff" }, day([T4]), 23 * 60 + 30);
	assert.deepEqual([staff.reason, staff.canOverride, staff.tableIds], ["outside_hours", true, ["T4"]]);
});

test("同時に店内にいる人数の上限。帰った組は数えない", () => {
	const limited = { ...rules, concurrentMaxCovers: 6 };
	const d = day([T4, T2, table("T4b", 1, 4)], [booking("a", "T4", 17 * 60, 19 * 60, 4)]);
	const result = findSlots(limited, { ...query, partySize: 3 }, d).slots;
	assert.equal(reasonAt(result, 18 * 60), "concurrent_limit");
	assert.equal(reasonAt(result, 19 * 60), null);
	const staff = judgeStart(limited, { ...query, partySize: 3, channel: "staff" }, d, 18 * 60);
	assert.deepEqual([staff.reason, staff.canOverride, staff.tableIds], ["concurrent_limit", true, ["T4b"]]);
	// 上限があるのに «いま何人いるか» を渡し忘れたら、黙って通さずに落とす
	assert.throws(() => findSlots(limited, query, { ...d, occupancy: undefined }), /OCCUPANCY_REQUIRED/);
});

test("早い時期だけの最低人数。N 日前までは 4 名卓を 2 名に売らず、近づいたら売る", () => {
	const early = { ...rules, earlyMinPartyDays: 3 };
	const tables = [table("T4", 1, 4, { earlyMinParty: 3 })];
	const ask = (today: string, partySize = 2) =>
		findSlots(early, { ...query, today, nowMs: at(12 * 60, today), partySize }, day(tables)).slots;
	assert.equal(reasonAt(ask("2026-12-22"), 18 * 60), "early_min_party");
	assert.equal(reasonAt(ask("2026-12-22", 3), 18 * 60), null);
	assert.equal(reasonAt(ask("2026-12-23"), 18 * 60), null);
	const staff = findSlots(early, { ...query, channel: "staff", today: "2026-12-01" }, day(tables)).slots[0];
	assert.deepEqual([staff.reason, staff.canOverride, staff.tableIds], ["early_min_party", true, ["T4"]]);
});

test("満席でも、短い滞在なら入る長さがあれば返す", () => {
	const short = {
		...rules,
		durationRules: [{ minParty: 1, maxParty: 4, servicePeriodId: null, durationMinutes: 120, shortMinutes: 90 }],
	};
	const d = day([T2], [booking("late", "T2", 18 * 60 + 30, 20 * 60 + 30)]);
	const slot = findSlots(short, query, d).slots[0];
	assert.deepEqual([slot.reason, slot.shortStay?.durationMinutes, slot.shortStay?.tableIds], ["full", 90, ["T2"]]);
	assert.equal(slot.shortStay?.endMs, at(18 * 60 + 30));
	// 90 分でも入らない時刻と、時間の決まったコースでは出さない
	assert.equal(findSlots(short, query, d).slots[2].shortStay, null);
	const fixed = findSlots(short, { ...query, course: course({ durationMinutes: 120 }) }, d).slots[0];
	assert.deepEqual([fixed.reason, fixed.shortStay], ["full", null]);
});

test("コースの締切（前日 21 時まで）・1 日の数・曜日・席の種類", () => {
	const ask = (c: AvailabilityCourse, extra: Partial<AvailabilityQuery> = {}, sold?: number) =>
		findSlots(
			rules,
			{ ...query, course: c, ...extra },
			day([T4, table("P", 1, 4, { seatTypeId: "private" })], [], {
				courseSoldCount: sold,
			}),
		);
	const eve = course({ cutoffDays: 1, cutoffMinute: 21 * 60 });
	assert.equal(ask(eve, { nowMs: at(21 * 60, "2026-12-24"), today: "2026-12-24" }).dayReason, null);
	assert.equal(ask(eve, { nowMs: at(21 * 60 + 1, "2026-12-24"), today: "2026-12-24" }).dayReason, "course_cutoff");
	assert.equal(ask(course({ dailyLimit: 10 }), {}, 8).dayReason, null);
	assert.equal(ask(course({ dailyLimit: 10 }), {}, 9).dayReason, "course_sold_out");
	assert.equal(ask(course({ dailyLimit: 10 }), { courseQuantity: 1 }, 9).dayReason, null);
	assert.throws(() => ask(course({ dailyLimit: 10 })), /COURSE_SOLD_COUNT_REQUIRED/);
	assert.equal(ask(course({ daysOfWeek: [0, 6] })).dayReason, "course_unavailable");
	assert.deepEqual(ask(course({ seatTypeIds: ["private"] })).slots[0].tableIds, ["P"]);
	assert.equal(ask(course({ seatTypeIds: ["private"] }), { seatTypeId: "table" }).dayReason, "course_unavailable");
	// 店の人には、一覧でも «超えられる» と付いて見える
	const staff = ask(eve, { channel: "staff" }).slots[0];
	assert.deepEqual([staff.isAvailable, staff.reason, staff.canOverride], [false, "course_cutoff", true]);
});

test("祝日を日曜として扱う・休む。その日のために入れた特別営業は «祝日は休み» より強い", () => {
	const ask = (holidayRule: AvailabilityRules["holidayRule"], extra: Partial<AvailabilityDay> = {}) =>
		findSlots({ ...rules, holidayRule }, query, day([T4], [], { isHoliday: true, ...extra }));
	assert.equal(ask("as_weekday").slots.length > 0, true);
	// 日曜の枠が無い店なので、日曜として扱うと休みになる
	assert.equal(ask("as_sunday").dayReason, "closed_day");
	assert.equal(ask("closed").dayReason, "closed_day");
	const special = { overrides: [{ kind: "special_hours" as const, startMinute: 840, endMinute: 1020 }] };
	assert.deepEqual(open(ask("closed", special).slots), ["14:00", "14:30", "15:00"]);
});

test("特別営業: 時間帯の近い枠の条件で、閉店までの長さを空けて受ける", () => {
	const [base] = rules.periods;
	const lunch = { ...base!, id: "lunch", startMinute: 690, lastEntryMinute: 840, endMinute: 900 };
	const dinner = { ...base!, id: "dinner", startMinute: 1020, lastEntryMinute: 1260, endMinute: 1380 };
	const hours = (startMinute: number, endMinute: number) => ({
		kind: "special_hours" as const,
		startMinute,
		endMinute,
	});
	const found = periodsFor([lunch, dinner], query.serviceDate, [hours(660, 840), hours(960, 1200), hours(720, 750)]);
	assert.deepEqual(
		found.map((period) => [period.id, period.startMinute, period.lastEntryMinute, period.endMinute]),
		// 短すぎて長さを空けられない日は、開店の時刻だけ受ける
		[
			["lunch", 660, 780, 840],
			["dinner", 960, 1080, 1200],
			["lunch", 720, 720, 750],
		],
	);
});

test("貸切の時間にはほかの予約が入らない。貸切は、予約のある時間に入らない", () => {
	const hire = { startMs: at(18 * 60), endMs: at(21 * 60) };
	const during = findSlots(rules, query, day([T4], [], { privateHires: [hire] })).slots;
	assert.equal(reasonAt(during, 17 * 60), "private_hire");
	assert.equal(reasonAt(during, 21 * 60), null);
	const d = day([T4, T2], [booking("a", "T2", 19 * 60, 21 * 60)]);
	const ask = (minute: number, channel: AvailabilityQuery["channel"]) =>
		judgeStart(rules, { ...query, partySize: 30, isPrivateHire: true, channel }, d, minute);
	assert.deepEqual([ask(18 * 60, "web").reason, ask(18 * 60, "web").canOverride], ["private_hire_conflict", false]);
	assert.equal(ask(18 * 60, "staff").canOverride, true);
	assert.deepEqual([ask(17 * 60, "web").isAvailable, ask(17 * 60, "web").tableIds], [true, ["T4", "T2"]]);
});

test("店の端末が切れている間は、残りが取り置きの数になった時刻だけ満席と返す", () => {
	const guarded = { ...rules, keepFreeTables: 1 };
	const d = day([T4, T2], [booking("a", "T2", 17 * 60, 19 * 60)]);
	const slots = findSlots(guarded, query, d).slots;
	assert.equal(reasonAt(slots, 17 * 60), "kept_for_store");
	assert.deepEqual([reasonAt(slots, 19 * 60), slots.find((s) => s.minute === 19 * 60)?.remainingTables], [null, 2]);
	assert.equal(judgeStart(guarded, { ...query, channel: "staff" }, d, 17 * 60).isAvailable, true);
});

test("1 つの時刻の判定は、一覧と同じ答えになる", () => {
	const strict = { ...rules, arrivalMaxGroups: 1, concurrentMaxCovers: 6, earlyMinPartyDays: 1 };
	const d = day(
		[T2, T4, table("C", 1, 6, { isShared: true, earlyMinParty: 2 })],
		[booking("a", "T4", 18 * 60, 20 * 60, 4), booking("b", "T2", 19 * 60, 21 * 60)],
	);
	for (const channel of ["web", "staff"] as const) {
		for (const partySize of [1, 2, 3, 5]) {
			const q = { ...query, channel, partySize };
			for (const slot of findSlots(strict, q, d).slots) assert.deepEqual(judgeStart(strict, q, d, slot.minute), slot);
		}
	}
});
