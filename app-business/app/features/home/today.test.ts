import { toServiceTime } from "@shared/domain/serviceDate";
import { describe, expect, it } from "vitest";
import { attentionOf } from "../inbox/attention";
import { hm, phone, play } from "../ledger/testing";
import { careOf, coursesOf, hoursOf, periodsOf, summaryOf, upcomingOf, visitsOf } from "./today";

const now = { isToday: true, canSeat: true };
const kinds = (
	...[state, nowMs, options = now]: [...Parameters<typeof attentionOf>] | [Parameters<typeof attentionOf>[0], number]
) => attentionOf(state, nowMs, options).map((one) => one.kind);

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
	const hourOf = (ms: number) =>
		Math.floor(toServiceTime(new Date(ms), state.timeZone, state.settings.dayEndHour).minute / 60);

	it("キャンセルした予約を、組数・人数・来店予定に入れない", () => {
		expect(summaryOf(state)).toEqual({ groups: 3, people: 10, arrived: 0, unassigned: 0 });
		expect(upcomingOf(state).map((row) => row.id)).toEqual(["a", "b", "c"]);
		expect(coursesOf(state)).toEqual([]);
	});

	it("来店済みの組数には、着席中の予約を入れる", () => {
		const seated = play([{ type: "reservation.action", id: "a", action: "seat" }], state, hm("18:00")).state;
		expect(summaryOf(seated)).toMatchObject({ groups: 3, arrived: 1 });
		expect(periodsOf(seated)).toMatchObject([{ groups: 3, people: 10, inHouse: 1, toCome: 2 }]);
	});

	it("注意が必要な予約は、アレルギー・記念日・団体・メモのある、退店前の予約だけ", () => {
		expect(careOf(state).map((row) => row.id)).toEqual(["a", "c"]);
	});

	it("過ぎた日の表には、来店済みの予約も時刻順に並べる", () => {
		const booked = play([phone("b", "20:00"), phone("a", "18:00")]).state;
		const { state: seated } = play([{ type: "reservation.action", id: "a", action: "seat" }], booked, hm("18:01"));
		expect(upcomingOf(seated).map((row) => row.id)).toEqual(["b"]);
		expect(visitsOf(seated).map((row) => row.id)).toEqual(["a", "b"]);
	});

	it("1 時間ごとの来店人数。予約の無い時間も 0 で入れる", () => {
		const load = hoursOf(state, hourOf)!;
		expect(load.hours).toEqual([
			{ hour: 18, groups: 2, people: 4 },
			{ hour: 19, groups: 0, people: 0 },
			{ hour: 20, groups: 1, people: 6 },
		]);
		expect(load.peak.hour).toBe(20);
		expect(load.first.id).toBe("a");
		expect(load.endMs).toBeGreaterThan(hm("20:00"));
		expect(hoursOf(play([]).state, hourOf)).toBeNull();
	});
});
