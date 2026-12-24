import type { LedgerState } from "@shared/domain/ledger/types";
import { describe, expect, it } from "vitest";
import { apply, at, initialBoard, LOCKED_NAME, movesBetween, reservationId, undo } from "./board";

/** 見本のページの説明文は、ここで確かめた動きを書いている。落ちたら、文とデータの両方を見直す */
const seatsOf = (state: LedgerState) =>
	Object.fromEntries(
		Object.values(state.reservations)
			.filter((row) => row.status === "confirmed")
			.map((row) => [
				row.guestName,
				(state.seats[row.id] ?? []).map((seat) => state.tables[seat.tableId]!.name).join("+"),
			]),
	);
function expectNoOverlap(state: LedgerState) {
	const seats = Object.values(state.reservations)
		.filter((row) => row.status === "confirmed")
		.flatMap((row) => state.seats[row.id] ?? []);
	for (const a of seats)
		for (const b of seats)
			if (a !== b && a.tableId === b.tableId) expect(a.endMs <= b.startMs || b.endMs <= a.startMs).toBe(true);
}

describe("見本の台帳", () => {
	const start = initialBoard();

	it("6名の予約を登録すると、2名の予約だけが T7 から T3 へ移る", () => {
		const step = apply(start, "book", 1);
		expect(movesBetween(step.before, step.state)).toMatchObject([{ name: "林 浩二", from: "T7", to: "T3" }]);
		expect(seatsOf(step.state)).toMatchObject({ 新しい予約: "T7", [LOCKED_NAME]: "T8" });
		expectNoOverlap(step.state);
	});

	it("来店時刻を30分遅らせると、次の予約だけが T4 から T6 へ移る", () => {
		const step = apply(start, "delay", 1);
		expect(movesBetween(step.before, step.state)).toMatchObject([{ name: "吉田 彩香", from: "T4", to: "T6" }]);
		expect(step.state.reservations[reservationId("加藤 健一")]?.startMs).toBe(at("19:00"));
		expectNoOverlap(step.state);
	});

	it.each([
		["book", "delay"],
		["delay", "book"],
	] as const)("%s → %s の順でも動き、元に戻すと最初の席割りになる", (first, second) => {
		const one = apply(start, first, 1);
		const two = apply(one.state, second, 2);
		expect(movesBetween(two.before, two.state)).toHaveLength(1);
		expectNoOverlap(two.state);
		const back = undo(two, 3);
		expect(seatsOf(back)).toEqual(seatsOf(one.state));
		const origin = undo({ ...one, state: back }, 4);
		expect(seatsOf(origin)).toEqual(seatsOf(start));
		expect(seatsOf(apply(origin, first, 5).state)).toEqual(seatsOf(one.state));
	});
});
