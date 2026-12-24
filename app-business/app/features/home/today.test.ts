import { describe, expect, it } from "vitest";
import { hm, phone, play } from "../ledger/testing";
import { careOf, loadsOf, todosOf, upcomingOf } from "./today";

const can = { seat: true };
const kinds = (...args: Parameters<typeof todosOf>) => todosOf(...args).map((todo) => todo.kind);

describe("いま要る事", () => {
	it("卓が 1 つも無い店には、卓を登録することだけを言う", () => {
		const { state } = play([]);
		expect(kinds({ ...state, tables: {} }, hm("18:00"), can)).toEqual(["tables"]);
	});

	it("時刻を過ぎて来ていない組が出て、着いたら消える", () => {
		const { state } = play([phone("a", "18:00"), phone("b", "20:00")]);
		expect(kinds(state, hm("17:50"), can)).toEqual([]);
		expect(kinds(state, hm("18:40"), can)).toEqual(["late"]);
		const seated = play([{ type: "reservation.action", id: "a", action: "seat" }], state, hm("18:41")).state;
		expect(kinds(seated, hm("18:42"), can)).toEqual([]);
	});

	it("次の組の卓に前の組がいる間は «遅れ» でなく «まだ空いていない» と言う", () => {
		const first = play([phone("a", "17:30")]).state;
		const table = first.seats.a!.map((seat) => seat.tableId);
		const booked = play(
			[phone("b", "19:15"), { type: "seating.assign", reservationId: "b", tableIds: table }],
			first,
		).state;
		const { state } = play([{ type: "reservation.action", id: "a", action: "seat" }], booked, hm("17:30"));
		expect(kinds(state, hm("18:30"), can)).toEqual([]);
		expect(kinds(state, hm("19:05"), can)).toEqual(["occupied"]);
		expect(kinds(state, hm("19:50"), can)).toEqual(["occupied"]);
	});

	it("気をつけるお客様は、アレルギー・お祝い・団体・申し送りのある、まだ帰っていない組だけ", () => {
		const { state } = play([
			phone("a", "18:00", 2, { allergies: ["えび"] }),
			phone("b", "18:30", 2),
			phone("c", "19:00", 2, { occasion: "誕生日" }),
			phone("d", "19:30", 2, { allergies: ["卵"] }),
			{ type: "reservation.action", id: "d", action: "cancel" },
		]);
		expect(careOf(state).map((row) => row.id)).toEqual(["a", "c"]);
		expect(upcomingOf(state).map((row) => row.id)).toEqual(["a", "b", "c"]);
		const [dinner] = loadsOf(state, (ms) => new Date(ms + 9 * 3_600_000).getUTCHours());
		expect([dinner!.groups, dinner!.covers, dinner!.hours]).toEqual([
			3,
			6,
			[
				{ hour: 18, covers: 4 },
				{ hour: 19, covers: 2 },
			],
		]);
	});
});
