import { describe, expect, it } from "vitest";
import { dueCommands } from "@shared/domain/ledger/clock";
import type { LedgerCommand, ReservationCreate } from "@shared/domain/ledger/commands";
import { demoLedger } from "../../../offline/demo/seed";
import { findMoveProposal } from "../../../offline/demo/testing";
import { DAY, hm, phone, play, tableId } from "../testing";
import { changesOfDay, labelOf, revertOf, splitsOf, unchangedCount, whyOf } from "./changes";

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

describe("席割りの変更点", () => {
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

	it("取り消し・別の日への変更・無断・誤登録を、別々の種別で出す", () => {
		const labels = (commands: LedgerCommand[], now?: number) => {
			const { state } = play(commands, reviewed, now);
			return changesOfDay(state).map((change) => labelOf(change.kind, change.row));
		};
		expect(labels([{ type: "reservation.action", id: "b", action: "cancel", cancelledBy: "guest" }])).toEqual([
			"removed",
		]);
		expect(labels([{ type: "reservation.action", id: "b", action: "no_show" }], hm("19:30"))).toEqual(["no_show"]);
		expect(labels([{ type: "reservation.action", id: "b", action: "delete" }])).toEqual(["deleted"]);
		// 別の日へ移った予約は、この日の台帳に行が無い
		const { b: _, ...rest } = reviewed.reservations;
		const { b: __, ...seats } = reviewed.seats;
		const [moved] = changesOfDay({ ...reviewed, reservations: rest, seats });
		expect(labelOf(moved!.kind, moved!.row)).toBe("other_day");
	});

	it("席割りの確定後に席を空けるための移動は、移した者を断定しない（#2302）", () => {
		const { state } = play(
			[{ type: "day.freeze", override: "確認済み" }],
			demoLedger("standard", { serviceDate: DAY, nowMs: hm("12:00") }),
		);
		const { startMs, partySize, proposal } = findMoveProposal(state, hm("12:00"));
		const command = { ...(phone("new", "19:00", partySize) as ReservationCreate), startMs, confirmedMoves: proposal };
		const moved = changesOfDay(play([command], state).state).filter((change) => change.kind === "moved");
		expect(moved.map((change) => [change.reservationId, whyOf(change)])).toEqual(
			proposal.moves.map((move) => [move.reservationId, "whyMadeRoom"]),
		);
	});

	it("席割りの確定後に、来店中の組の滞在が延びて自動で移った次の予約も、変更点に出す（#2302）", () => {
		const day = play([phone("now", "18:00"), phone("next", "20:00")]).state;
		const seat = seatsOf(day, "now");
		const frozen = play(
			[
				...(seatsOf(day, "next").join() === seat.join()
					? []
					: [{ type: "seating.assign", reservationId: "next", tableIds: seat } as const]),
				{ type: "seating.lock", reservationId: "next", lock: "none" },
				{ type: "day.freeze" },
				{ type: "reservation.action", id: "now", action: "seat" },
			],
			day,
			hm("18:00"),
		).state;
		expect(seatsOf(frozen, "next")).toEqual(seat);
		// 退店の予定を過ぎても帰っていない組の帯を、定時の処理が延ばす
		const [late] = dueCommands(frozen, hm("20:00")).filter(({ command }) => command.type === "reservation.extend");
		const { state } = play([late!.command], frozen, hm("20:00"));
		expect(seatsOf(state, "next")).not.toEqual(seat);
		expect(changesOfDay(state).map((change) => [change.reservationId, change.kind, whyOf(change)])).toEqual([
			["next", "moved", "whyMadeRoom"],
		]);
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
