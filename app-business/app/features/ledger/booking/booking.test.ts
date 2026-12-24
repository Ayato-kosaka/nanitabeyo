import { describe, expect, it } from "vitest";
import type { LedgerState } from "@shared/domain/ledger/types";
import { hm, phone, play, tableId } from "../testing";
import { changesOf, draftOf, emptyDraft } from "./draft";
import { offlineAnswer, placementOf } from "./placement";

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
