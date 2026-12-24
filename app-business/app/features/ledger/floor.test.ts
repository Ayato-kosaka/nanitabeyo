import { expect, it } from "vitest";
import { bookedOf, seatingTodo } from "./booked";
import { floorAt } from "./floor";
import { hm, phone, play } from "./testing";

it("予定の時刻を過ぎても、退店を押すまでは «いる» と出す", () => {
	const { state } = play([phone("a", "18:00")]);
	const table = state.seats.a![0]!.tableId;
	const at = (from: typeof state, time: string) => floorAt(from, hm(time)).find((item) => item.table.id === table)!;
	expect(at(state, "17:30").now).toEqual([]);
	expect(at(state, "17:30").next?.reservation.id).toBe("a");
	expect(at(state, "18:30").now.map((seat) => seat.reservation.id)).toEqual(["a"]);
	// 来ていない組は、予定の時刻が過ぎれば卓を空ける
	expect(at(state, "22:00").now).toEqual([]);
	const seated = play([{ type: "reservation.action", id: "a", action: "seat" }], state, hm("18:00")).state;
	expect(at(seated, "22:00").now.map((seat) => seat.reservation.id)).toEqual(["a"]);
	const left = play([{ type: "reservation.action", id: "a", action: "leave" }], seated, hm("19:00")).state;
	expect(at(left, "19:01").now).toEqual([]);
});

it("組数は取り消しを数えず、まだ確かめていない日は «変わった所» を 0 件にする", () => {
	const first = play([phone("a", "18:00"), phone("b", "19:00", 3)]).state;
	expect(bookedOf(first)).toEqual({ groups: 2, covers: 5 });
	expect(seatingTodo(first)).toEqual({ loose: 0, changed: 0, isWaiting: false });
	const { state } = play(
		[{ type: "day.freeze" }, { type: "reservation.action", id: "b", action: "cancel", cancelledBy: "guest" }],
		first,
	);
	expect(bookedOf(state)).toEqual({ groups: 1, covers: 2 });
	expect(seatingTodo(state).changed).toBe(1);
});
