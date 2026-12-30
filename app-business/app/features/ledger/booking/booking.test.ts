import { describe, expect, it } from "vitest";
import type { LedgerState } from "@shared/domain/ledger/types";
import { demoLedger } from "../../../offline/demo/seed";
import { findMoveProposal } from "../../../offline/demo/testing";
import { DAY, hm, phone, play, tableId } from "../testing";
import { changesOf, createCommandOf, draftOf, emptyDraft, isEmailOk, patchOf } from "./draft";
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

	it("卓の決まっていない予約のために席を取っていることが満席の理由のとき、その組数を示す", () => {
		const full = fullAtSeven();
		expect(placementOf(full, at(19), NOON).looseHeld).toBe(0);
		const { state } = play([{ type: "seating.unassign", reservationId: "g0" }], full);
		const { judged, looseHeld } = placementOf(state, at(19), NOON);
		expect([judged.isAvailable, looseHeld]).toEqual([false, 1]);
		expect(placementOf(state, at(12), NOON).looseHeld).toBe(0);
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

describe("配席の確定後の席の移動（#2302）", () => {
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
		expect(reviewOf(command, refused("moves_unconfirmed", { moveProposal: proposal }), "asked")).toEqual({
			command: plain,
			proposal,
			change: null,
		});
		const changed = (moveProposal: typeof proposal | null, isOpen: boolean) =>
			reviewOf(command, refused("moves_changed", { moveProposal, isOpen }), "reviewed");
		expect(changed(proposal, false)).toMatchObject({ proposal, change: "updated" });
		expect(changed(null, true)).toMatchObject({ proposal: null, change: "open" });
		expect(changed(null, false)).toMatchObject({ proposal: null, change: "gone" });
		expect(reviewOf(command, refused("moves_offline"), "reviewed")).toMatchObject({ change: "offline" });
	});
	it("空席として送信した後にほかの端末がその席を使っていたら、その旨を示して席の移動を確認してもらう", () => {
		const taken = refused("moves_unconfirmed", { moveProposal: proposal });
		expect(reviewOf(command, taken, "sent")).toMatchObject({ proposal, change: "taken" });
		expect(reviewOf(command, taken, "reviewed")).toMatchObject({ proposal, change: "updated" });
	});
	it("席の移動と関係のない理由では、確認の画面を開かない", () => {
		expect(reviewOf(command, refused("full"), "asked")).toBeNull();
		expect(reviewOf(command, refused("full"), "sent")).toBeNull();
		expect(reviewOf(command, refused("full"), "reviewed")).toMatchObject({ change: "gone" });
		expect(reviewOf(command, refused("closed_day"), "reviewed")).toBeNull();
	});
});

describe("登録できなかった予約の内容を引き継ぐ（#2302）", () => {
	it("入力欄に戻した内容から、同じ予約を作り直せる", () => {
		const { state } = play([]);
		const ids = { id: "00000000-0000-4000-8000-000000000001", code: "ABC123" };
		const table = tableId(state, "T1");
		const full = {
			...at(19, 4),
			childCount: 1,
			durationMinutes: 90,
			tableId: table,
			courses: [{ courseId: "course", quantity: 4 }],
			guestId: "guest",
			name: "見本 花子",
			phone: "090-1234-5678",
			email: "hanako@example.com",
			allergies: ["えび"],
			guestRequest: "窓側の席",
			occasion: "誕生日",
			staffNote: "入口近くは避ける",
			tags: ["常連"],
		};
		for (const draft of [full, at(19)]) {
			const tables = draft.tableId ? [draft.tableId] : null;
			const sent = createCommandOf(state, draft, tables, ids);
			const again = { ...emptyDraft({ minute: draft.minute, partySize: 2, tableId: null }), ...patchOf(sent) };
			expect(createCommandOf(state, again, tables, ids)).toEqual(sent);
		}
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

	it("#2267 メールアドレスを登録・変更・削除する。空欄と形の誤りを区別する", () => {
		const email = "hanako@example.com";
		expect(changesOf(before, { ...before, email: " Hanako@Example.com " }).changes).toEqual({ guestEmail: email });
		const registered = { ...draftOf(state, { ...row, guestEmail: email }, ""), startMs: row.startMs };
		expect(registered.email).toBe(email);
		expect(changesOf(registered, { ...registered, email: "" })).toEqual({
			changes: { guestEmail: null },
			values: { guestEmail: email },
		});
		expect(["", email, "hanako"].map((text) => isEmailOk({ email: text }))).toEqual([true, true, false]);
		// 保存の API が断るアドレスは、画面でも形式の誤りとする
		expect(["a..b@example.com", "a.@example.com"].map((text) => isEmailOk({ email: text }))).toEqual([false, false]);
	});

	it("消した項目は空にして送る", () => {
		const { changes } = changesOf(before, { ...before, allergies: [], staffNote: "" });
		expect(changes).toEqual({ allergies: [], staffNote: null });
	});
});
