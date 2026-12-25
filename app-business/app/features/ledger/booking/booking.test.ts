import { describe, expect, it } from "vitest";
import type { LedgerState } from "@shared/domain/ledger/types";
import { demoLedger } from "../../../offline/demo/seed";
import { findMoveProposal } from "../../../offline/demo/testing";
import { DAY, hm, phone, play, tableId } from "../testing";
import { changesOf, draftOf, emptyDraft } from "./draft";
import { reviewOf } from "./moveReview";
import { fitOf, offlineAnswer, placementOf } from "./placement";

const NOON = hm("12:00");
const at = (hour: number, partySize = 2) => emptyDraft({ minute: hour * 60, partySize, tableId: null });
/** 19:00 に、2 名で座れる卓をすべて埋める */
function fullAtSeven(): LedgerState {
	let { state } = play([]);
	for (let index = 0; index < 60; index++) {
		if (!placementOf(state, at(19), NOON).judged.isAvailable) return state;
		({ state } = play([phone(`g${index}`, "19:00")], state));
	}
	throw new Error("埋まらない");
}

describe("電話を受けながら入れる", () => {
	it("空いていれば卓が決まり、満席なら近い時刻の順に入れる方法が出る", () => {
		const free = placementOf(play([]).state, at(19), NOON);
		expect(free.judged.isAvailable).toBe(true);
		expect(free.alternatives).toEqual([]);

		const full = placementOf(fullAtSeven(), at(19), NOON);
		expect(full.judged.isAvailable).toBe(false);
		const times = full.alternatives.flatMap((way) => (way.kind === "time" ? [way.minute] : []));
		expect(times.length).toBeGreaterThan(0);
		expect(times).toEqual([...times].sort((a, b) => a - b));
		expect(times).not.toContain(19 * 60);
	});

	it("もう過ぎた時刻は勧めない", () => {
		const { alternatives } = placementOf(fullAtSeven(), at(19), hm("18:50"));
		for (const way of alternatives) if (way.kind === "time") expect(way.minute).toBeGreaterThanOrEqual(18 * 60 + 50);
	});

	it("切れている間は、残りが 1 卓か写しが古ければ折り返しにする", () => {
		const { state } = play([]);
		const table = tableId(state, "T1");
		const answer = (remainingTables: number, asOfMs: number | null, from = state) =>
			offlineAnswer(from, { tableIds: [table], remainingTables }, asOfMs, NOON);
		expect(answer(5, NOON - 60_000)).toBe("tentative");
		expect(answer(1, NOON - 60_000)).toBe("callback");
		expect(answer(5, NOON - 25 * 3_600_000)).toBe("callback");
		expect(answer(5, null)).toBe("callback");
		const inHouse = {
			...state,
			tables: { ...state.tables, [table]: { ...state.tables[table]!, isWebSellable: false } },
		};
		expect(answer(1, NOON - 60_000, inHouse)).toBe("confirm");
	});
});

describe("席割りの確定後の席の移動（#2302）", () => {
	it("移せば入る時刻を «席の移動» とし、調べない画面では満席のままにする", () => {
		// お試しの店舗の 1 日を、来店の始まる前に確定する
		const { state } = play(
			[{ type: "day.freeze", override: "確認済み" }],
			demoLedger("standard", { serviceDate: DAY, nowMs: NOON }),
		);
		const { startMs, partySize, proposal } = findMoveProposal(state, NOON);
		const wanted = { ...at(0, partySize), minute: (startMs - hm("00:00")) / 60_000 };
		expect(fitOf(placementOf(state, wanted, NOON).judged)).not.toBe("move");
		const { judged, slots } = placementOf(state, wanted, NOON, { proposesMoves: true });
		expect(judged.moveProposal).toEqual(proposal);
		expect(fitOf(slots.find((slot) => slot.minute === wanted.minute)!)).toBe("move");
	});
	it("空き → 席の移動 → 短い滞在 → 満席 の順に示す", () => {
		const moveProposal = { tableIds: ["a"], moves: [] };
		const shortStay = { durationMinutes: 90 } as never;
		expect(fitOf({ isAvailable: true, shortStay, moveProposal })).toBe("open");
		expect(fitOf({ isAvailable: false, shortStay, moveProposal })).toBe("move");
		expect(fitOf({ isAvailable: false, shortStay, moveProposal: null })).toBe("short");
		expect(fitOf({ isAvailable: false, shortStay: null, moveProposal: null })).toBe("full");
	});

	const command = {
		...(phone("new", "19:00", 4) as Extract<ReturnType<typeof phone>, { type: "reservation.create" }>),
		confirmedMoves: { tableIds: ["old"], moves: [] },
	};
	const proposal = { tableIds: ["a"], moves: [] };
	const refused = (code: string, details: object = {}) => ({ code, details, canOverride: false }) as never;
	it("状態が変わっていたら、断られた理由に入っている新しい案で確認し直す", () => {
		const plain = { ...command, confirmedMoves: undefined };
		expect(reviewOf(command, refused("moves_unconfirmed", { moveProposal: proposal }), false)).toEqual({
			command: plain,
			proposal,
			change: null,
		});
		const changed = (moveProposal: typeof proposal | null, isOpen: boolean) =>
			reviewOf(command, refused("moves_changed", { moveProposal, isOpen }), true);
		expect(changed(proposal, false)).toMatchObject({ proposal, change: "updated" });
		expect(changed(null, true)).toMatchObject({ proposal: null, change: "open" });
		expect(changed(null, false)).toMatchObject({ proposal: null, change: "gone" });
		expect(reviewOf(command, refused("moves_offline"), true)).toMatchObject({ change: "offline" });
	});
	it("席の移動と関係のない理由では、確認の画面を開かない", () => {
		expect(reviewOf(command, refused("full"), false)).toBeNull();
		expect(reviewOf(command, refused("full"), true)).toMatchObject({ change: "gone" });
		expect(reviewOf(command, refused("closed_day"), true)).toBeNull();
	});
});

describe("内容を直す", () => {
	const { state } = play([phone("a", "19:00", 2, { allergies: ["えび"], staffNote: "窓ぎわ" })]);
	const row = state.reservations.a!;
	const before = { ...draftOf(state, row, ""), startMs: row.startMs };

	it("直していない項目は送らない。ほかの端末の変更を消さないため", () => {
		expect(changesOf(before, { ...before }).changes).toEqual({});
		const { changes, values } = changesOf(before, { ...before, partySize: 4, staffNote: "窓ぎわ" });
		expect(changes).toEqual({ partySize: 4 });
		expect(values).toEqual({ partySize: 2 });
	});

	it("消した項目は空にして送る", () => {
		const { changes } = changesOf(before, { ...before, allergies: [], staffNote: "" });
		expect(changes).toEqual({ allergies: [], staffNote: null });
	});
});
