import { describe, expect, it } from "vitest";
import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { hm, phone, play, tableId } from "../testing";
import { changesOfDay, revertOf, splitsOf, unchangedCount, whyOf } from "./changes";

const start = play([phone("a", "18:00"), phone("b", "19:00"), phone("c", "19:00"), phone("d", "20:00", 4)]);
const T = (name: string) => tableId(start.state, name);
const seatsOf = (state = start.state, id: string) => state.seats[id]!.map((seat) => seat.tableId);
const freeTable = ["T1", "T2", "T3", "T4", "T5", "T6", "T7"]
	.map(T)
	.find((id) => !["a", "b", "c", "d"].some((row) => seatsOf(start.state, row).includes(id)))!;
const reviewed = play([{ type: "day.freeze" }], start.state).state;
const changed = play(
	[
		{ type: "seating.assign", reservationId: "a", tableIds: [freeTable] },
		{ type: "reservation.action", id: "b", action: "cancel", cancelledBy: "guest" },
		{ type: "reservation.update", id: "d", changes: { startMs: hm("20:30") } },
		phone("e", "21:00"),
	],
	reviewed,
).state;

describe("締めの見比べ", () => {
	it("変わった予約だけを、理由つきで時刻の順に並べる", () => {
		const changes = changesOfDay(changed);
		expect(changes.map((change) => [change.reservationId, change.kind, whyOf(change)])).toEqual([
			["a", "moved", "whyStaff"],
			["b", "removed", "whyGuestCancel"],
			["d", "retimed", "whyNone"],
			["e", "added", "whyNone"],
		]);
		expect(unchangedCount(changed, changes)).toBe(1);
	});

	it("まだ確かめていない日は、全部を «足された» と言わない", () => {
		expect(changesOfDay(start.state)).toEqual([]);
	});

	it("1 件ずつ戻すと、前に確かめた席割りに戻る", () => {
		const undo = changesOfDay(changed).flatMap((change): LedgerCommand[] => revertOf(change));
		const back = play(undo, changed).state;
		expect(changesOfDay(back).map((change) => change.reservationId)).toEqual(["e"]);
		expect(seatsOf(back, "a")).toEqual(seatsOf(start.state, "a"));
	});

	it("左右の表には、変わった予約が触れた卓だけを出す", () => {
		const [split, ...rest] = splitsOf(changed, changesOfDay(changed));
		expect(rest).toEqual([]);
		const lanes = split!.lanes.map((lane) => lane.tableId);
		expect(lanes).toContain(freeTable);
		expect(new Set(lanes).size).toBe(lanes.length);
		const touched = new Set(
			changesOfDay(changed).flatMap((change) => [...(change.from?.tableIds ?? []), ...(change.to?.tableIds ?? [])]),
		);
		expect(new Set(lanes)).toEqual(touched);
		expect(split!.before.some((card) => card.reservationId === "b" && card.kind === "removed")).toBe(true);
		expect(split!.after.some((card) => card.reservationId === "b")).toBe(false);
	});
});
