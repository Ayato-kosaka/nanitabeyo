import type { Slot } from "@shared/domain/availability";
import { describe, expect, it } from "vitest";
import { attentionOf } from "../inbox/attention";
import { hm, phone, play } from "../ledger/testing";
import {
	careOf,
	coursesOf,
	hoursOf,
	isClosedDay,
	openTimesOf,
	peakOf,
	periodsOf,
	summaryOf,
	upcomingOf,
	visitsOf,
} from "./today";

const now = { isToday: true };
const kinds = (
	...[state, nowMs, options = now]: [...Parameters<typeof attentionOf>] | [Parameters<typeof attentionOf>[0], number]
) => attentionOf(state, nowMs, options).map((one) => one.kinds.join("+"));

describe("要対応", () => {
	it("時刻を過ぎて来店していない予約が出て、着席すると消える", () => {
		const { state } = play([phone("a", "18:00"), phone("b", "20:00")]);
		expect(kinds(state, hm("17:50"))).toEqual([]);
		expect(kinds(state, hm("18:40"))).toEqual(["late"]);
		const seated = play([{ type: "reservation.action", id: "a", action: "seat" }], state, hm("18:41")).state;
		expect(kinds(seated, hm("18:42"))).toEqual([]);
	});

	it("次の予約の卓を前の予約が使用中の間は、未到着ではなく «卓が使用中» とする", () => {
		const first = play([phone("a", "17:30")]).state;
		const table = first.seats.a!.map((seat) => seat.tableId);
		const booked = play(
			[phone("b", "19:15"), { type: "seating.assign", reservationId: "b", tableIds: table }],
			first,
		).state;
		const { state } = play([{ type: "reservation.action", id: "a", action: "seat" }], booked, hm("17:30"));
		expect(kinds(state, hm("18:30"))).toEqual([]);
		expect(kinds(state, hm("19:05"))).toEqual(["occupied"]);
		expect(kinds(state, hm("19:50"))).toEqual(["occupied"]);
	});
});

describe("その日の予約", () => {
	const { state } = play([
		phone("a", "18:00", 2, { allergies: ["えび"] }),
		phone("b", "18:30", 2),
		phone("c", "20:00", 6, { occasion: "誕生日" }),
		phone("d", "19:30", 2, { allergies: ["卵"] }),
		{ type: "reservation.action", id: "d", action: "cancel" },
	]);

	it("キャンセルした予約を、組数・人数・来店予定に入れない", () => {
		expect(summaryOf(state)).toEqual({
			groups: 3,
			people: 10,
			arrived: 0,
			unassigned: 0,
			walkIns: { groups: 0, people: 0 },
		});
		expect(upcomingOf(state).map((row) => row.id)).toEqual(["a", "b", "c"]);
		expect(coursesOf(state)).toEqual([]);
	});

	it("来店済みの組数には、着席中の予約を入れる", () => {
		const seated = play([{ type: "reservation.action", id: "a", action: "seat" }], state, hm("18:00")).state;
		expect(summaryOf(seated)).toMatchObject({ groups: 3, arrived: 1 });
		expect(periodsOf(seated)).toMatchObject([{ groups: 3, people: 10, inHouse: 1, toCome: 2 }]);
	});

	it("ウォークインは予約の組数・人数・来店済みに含めず、分けて数える。在席人数には含める", () => {
		const walkIn = play([{ type: "walk_in.seat", id: "w", code: "w", partySize: 4 }], state, hm("17:30")).state;
		expect(summaryOf(walkIn)).toMatchObject({ groups: 3, people: 10, arrived: 0, walkIns: { groups: 1, people: 4 } });
		expect(periodsOf(walkIn)).toMatchObject([{ groups: 3, people: 10 }]);
		expect(hoursOf(walkIn)!.hours[0]).toMatchObject({ hour: 17, people: 4, inHouse: 4 });
	});

	it("注意が必要な予約は、アレルギー・記念日・団体・メモのある、退店前の予約だけ。来店済みの組は後に置く", () => {
		expect(careOf(state).map((row) => row.id)).toEqual(["a", "c"]);
		const seated = play([{ type: "reservation.action", id: "a", action: "seat" }], state, hm("18:00")).state;
		expect(careOf(seated).map((row) => row.id)).toEqual(["c", "a"]);
	});

	it("過ぎた日の表には、来店済みの予約も時刻順に並べる", () => {
		const booked = play([phone("b", "20:00"), phone("a", "18:00")]).state;
		const { state: seated } = play([{ type: "reservation.action", id: "a", action: "seat" }], booked, hm("18:01"));
		expect(upcomingOf(seated).map((row) => row.id)).toEqual(["b"]);
		expect(visitsOf(seated).map((row) => row.id)).toEqual(["a", "b"]);
	});

	it("1 時間ごとの来店人数と、滞在中を含む在席人数。予約の無い時間も入れる", () => {
		const { state: day } = play([
			phone("a", "18:00", 2),
			phone("b", "18:00", 3),
			phone("c", "18:30", 2),
			phone("d", "20:00", 6),
		]);
		const load = hoursOf(day)!;
		expect(load.hours.slice(0, 3).map(({ hour, groups, people }) => [hour, groups, people])).toEqual([
			[18, 3, 7],
			[19, 0, 0],
			[20, 1, 6],
		]);
		// 19 時台に来店する組は無いが、18 時台の組が滞在している
		expect(load.hours[1]!.inHouse).toBe(7);
		expect(load.hours.every((hour) => hour.inHouse >= hour.people || hour.groups > 1)).toBe(true);
		expect(peakOf(load.hours, "people").hour).toBe(18);
		// 最初の時刻に来店する組を、すべて合計する
		expect(load.first).toMatchObject({ groups: 2, people: 5 });
		expect(load.last).toMatchObject({ groups: 1, people: 6 });
		expect(load.last.endMs).toBeGreaterThan(hm("20:00"));
		const tables = Object.values(day.tables).filter((table) => table.isActive);
		expect(load.seats).toBe(tables.reduce((sum, table) => sum + table.maxParty, 0));
		expect(load.hours[0]!.freeTables).toBeLessThan(tables.length);
		expect(hoursOf(play([]).state)).toBeNull();
	});

	it("営業する時間帯が無い日は、休業日とする", () => {
		expect(isClosedDay(state)).toBe(false);
		expect(isClosedDay({ ...state, periods: [] })).toBe(true);
	});
});

describe("2 名の予約を受けられる時刻", () => {
	const slots = (...open: boolean[]) =>
		open.map((isAvailable, index) => ({ isAvailable, startMs: hm("18:00") + index * 15 * 60_000 }) as Slot);
	const at = (text: string) => ({ startMs: hm(text) });

	it("残りの時刻がすべて受付できる・すべて受付できない・途中から受付できるを区別する", () => {
		expect(openTimesOf(slots(true, true), hm("17:00"))).toEqual({ kind: "all" });
		expect(openTimesOf(slots(false, false), hm("17:00"))).toEqual({ kind: "none" });
		expect(openTimesOf(slots(false, false, true, true), hm("17:00"))).toEqual({ kind: "from", ...at("18:30") });
		// 過ぎた時刻は、受付の可否に数えない
		expect(openTimesOf(slots(false, true, true), hm("18:05"))).toEqual({ kind: "all" });
		expect(openTimesOf(slots(true), hm("18:00"))).toBeNull();
	});

	it("受付できる時刻が途切れるときは、範囲ごとに示す", () => {
		expect(openTimesOf(slots(true, true, false, true, false), hm("17:00"))).toEqual({
			kind: "ranges",
			ranges: [
				{ ...at("18:00"), endMs: hm("18:15") },
				{ ...at("18:45"), endMs: hm("18:45") },
			],
		});
	});
});

describe("要対応の並び順", () => {
	it("本日期限を先に、期限の早い順に並べ、同じ予約の項目は 1 件にまとめる", () => {
		const { state } = play([phone("a", "20:00"), phone("b", "18:00"), phone("c", "19:00")]);
		const item = (id: string, kind: string, reservationId: string | null, payload: object = {}) => ({
			...inboxItem,
			id,
			kind,
			reservationId,
			payload,
		});
		const inbox = Object.fromEntries(
			[
				item("1", "delivery_failed", "a"),
				item("2", "payment", "a", { untilMs: hm("20:00") + 30 * 86_400_000 }),
				item("3", "delivery_failed", "b"),
				item("4", "correction", null, { code: "channel_unreadable" }),
				item("5", "correction", null, { code: "channel_rejected", startMs: hm("19:00") + 86_400_000 }),
				item("6", "new", "c"),
			].map((one) => [one.id, one]),
		) as typeof state.inbox;
		const found = attentionOf({ ...state, inbox }, hm("15:00"), now);
		expect(found.map((one) => [one.row?.id ?? null, one.kinds.join("+"), one.isDueToday])).toEqual([
			["b", "delivery_failed", true],
			["a", "delivery_failed+payment", true],
			[null, "unregistered", true],
			[null, "unregistered", false],
		]);
	});
});

const inboxItem = {
	status: "open" as const,
	createdMs: hm("10:00"),
	handledBy: null,
	handledMs: null,
	handledName: null,
};
