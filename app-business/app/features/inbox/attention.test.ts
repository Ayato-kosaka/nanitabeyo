import type { LedgerCommand } from "@shared/domain/ledger/commands";
import type { InboxItem, LedgerState } from "@shared/domain/ledger/types";
import { describe, expect, it } from "vitest";
import { hm, phone, play, tableId } from "../ledger/testing";
import { attentionOf } from "./attention";

const now = { isToday: true };
const act = (id: string, action: "seat" | "leave"): LedgerCommand => ({ type: "reservation.action", id, action });
const arrive = (id: string): LedgerCommand => ({ type: "reservation.mark", id, mark: "arrived", isOn: true });

/** 先の組が退店予定を過ぎても着席中で、同じ卓の 19:00 の組と重なっている */
function clashing(): LedgerState {
	const booked = play([phone("first", "17:00"), phone("next", "19:00")]).state;
	const table = tableId(booked, "T1");
	const seated = play(
		[
			{ type: "seating.assign", reservationId: "first", tableIds: [table] },
			{ type: "seating.assign", reservationId: "next", tableIds: [table] },
			act("first", "seat"),
		],
		booked,
		hm("17:00"),
	).state;
	return play(
		[{ type: "reservation.extend", id: "first", endMs: hm("19:45"), onConflict: "force" }],
		seated,
		hm("18:50"),
	).state;
}
const at = hm("19:20");
const found = (state: LedgerState, nowMs = at) => attentionOf(state, nowMs, now);

describe("席の重複", () => {
	it("相手が着席中なら «卓が使用中» とし、後の組の 1 件にまとめて、使用中の組と卓を示す", () => {
		const [one, ...rest] = found(clashing());
		expect(rest).toEqual([]);
		expect(one).toMatchObject({ kinds: ["occupied"], row: { id: "next" }, isOverdue: true, isWaiting: false });
		expect(one!.seated).toMatchObject({ row: { id: "first" }, tableId: tableId(clashing(), "T1") });
		expect(one!.items.map((item) => item.kind)).toEqual(["overlap"]);
	});

	it("先の組の退店を登録すると、要対応の件数が 1 件減る", () => {
		const state = clashing();
		const left = play([act("first", "leave")], state, at).state;
		// 残るのは、来店時刻を過ぎた後の組の «未到着» だけで、席の重複ではない
		expect(found(play([arrive("next")], state, at).state)).toHaveLength(1);
		expect(found(play([arrive("next")], left, at).state)).toEqual([]);
	});

	it("どちらの組も着席中なら «席の重複» のまま、先に着席した組を示す。どちらかが退店すると消える", () => {
		const both = play(
			[{ type: "reservation.action", id: "next", action: "seat", onConflict: "force" }],
			clashing(),
			at,
		).state;
		expect(found(both)).toMatchObject([{ kinds: ["overlap"], row: { id: "next" }, seated: { row: { id: "first" } } }]);
		for (const id of ["first", "next"]) expect(found(play([act(id, "leave")], both, at).state), id).toEqual([]);
	});
});

describe("対応する順", () => {
	it("来店済みで席の用意を待っている組 → 時刻を過ぎたもの → 本日中 → 明日以降の順に並べる", () => {
		const waiting = play([arrive("next")], clashing(), at).state;
		const booked = play([phone("late", "18:00"), phone("later", "21:00")], waiting, at).state;
		const failed = (id: string, reservationId: string | null, payload: object = {}): InboxItem => ({
			id,
			kind: reservationId ? "delivery_failed" : "correction",
			status: "open",
			reservationId,
			payload: { code: "call_guest", messageKind: "cancelled", ...payload },
			createdMs: hm("10:00"),
			handledBy: null,
			handledMs: null,
			handledName: null,
		});
		const inbox = {
			...booked.inbox,
			x: failed("x", "later"),
			y: failed("y", null, { code: "channel_rejected", startMs: hm("19:00") + 86_400_000 }),
		};
		expect(
			found({ ...booked, inbox }).map((one) => [one.row?.id, one.isWaiting, one.isOverdue, one.isDueToday]),
		).toEqual([
			["next", true, true, true],
			["late", false, true, true],
			["later", false, false, true],
			[undefined, false, false, false],
		]);
	});
});

describe("配席の確認", () => {
	const confirm = (state: LedgerState): LedgerState => ({
		...state,
		inbox: {
			f: {
				id: "f",
				kind: "freeze_confirm",
				status: "open",
				reservationId: null,
				payload: { serviceDate: state.serviceDate },
				createdMs: hm("16:00"),
				handledBy: null,
				handledMs: null,
				handledName: null,
			},
		},
	});

	it("自動配席が卓を変更する可能性のある、来店前の組だけを数える", () => {
		const { state } = play([phone("a", "19:30"), phone("b", "20:30"), phone("c", "21:00")]);
		const fixed = play(
			[{ type: "seating.assign", reservationId: "c", tableIds: state.seats.c!.map((seat) => seat.tableId) }],
			state,
		).state;
		const [one] = found(confirm(state), hm("18:00"));
		expect(one).toMatchObject({ kinds: ["freeze_confirm"], count: 3 });
		expect(found(confirm(fixed), hm("18:00"))[0]).toMatchObject({ count: 2 });
	});

	it("これから来店する組の卓がすべて決まっていれば、要対応に入れない", () => {
		const { state } = play([phone("a", "19:30")]);
		const seated = play([act("a", "seat")], state, hm("19:30")).state;
		expect(found(confirm(seated), hm("19:40"))).toEqual([]);
	});
});
