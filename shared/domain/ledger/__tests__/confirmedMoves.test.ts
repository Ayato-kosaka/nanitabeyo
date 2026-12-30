import assert from "node:assert/strict";
import test from "node:test";
import type { MoveProposal } from "../../availability";
import type { LedgerCommand } from "../commands";
import { decide } from "../decide";
import { reconcile } from "../merge";
import type { LedgerReason } from "../reasons";
import { diffSinceReview, slotsOf } from "../select";
import type { LedgerState } from "../types";
import {
	act,
	assertConsistent,
	guest,
	hm,
	openInbox,
	phone,
	play,
	refuse,
	run,
	staff,
	store,
	system,
	table,
	tablesOf,
	web,
} from "./fixture";

/** #2302 席割りの確定後に、スタッフの確認を条件として、来店前の予約の席を移して受ける */
const NOW = hm("15:00");
const now = (time: string, extra: object = {}) => staff({ nowMs: hm(time), ...extra });
/** 卓は選ぶが固定はしない */
const on = (id: string, time: string, partySize: number, tableId: string) =>
	phone(id, time, partySize, { tableIds: [tableId], lockTable: false });

/** 4 名卓 A と 2 名卓 B。19 時は A に 2 名の予約だけがあり、4 名は移さないと入らない */
function frozen(extra: LedgerCommand[] = [], settings = {}): LedgerState {
	const tables = [table("A", 1, 4), table("B", 1, 2)];
	return play(store({ tables, settings, state: { groups: [] } }), on("a", "19:00", 2, "A"), ...extra, [
		{ type: "day.freeze" },
		system({ nowMs: NOW }),
	]);
}
const PROPOSAL: MoveProposal = {
	tableIds: ["A"],
	moves: [{ reservationId: "a", startMs: hm("19:00"), partySize: 2, from: ["A"], to: ["B"] }],
};
const ask = (id = "n") => phone(id, "19:00", 4);
const confirmed = (moves: MoveProposal = PROPOSAL, extra: object = {}) =>
	phone("n", "19:00", 4, { confirmedMoves: moves, ...extra });
const proposalOf = (reason: LedgerReason) =>
	reason.code === "moves_unconfirmed" || reason.code === "moves_changed" ? reason.details.moveProposal : undefined;

test("確定の前は自動で移し、確定の後は案だけを返して、だれも移さない", () => {
	const open = play(
		store({ tables: [table("A", 1, 4), table("B", 1, 2)], state: { groups: [] } }),
		on("a", "19:00", 2, "A"),
	);
	assert.deepEqual(tablesOf(run(open, ask(), now("15:00")).state, "a"), ["B"]);

	const reason = refuse(frozen(), ask(), "moves_unconfirmed", now("15:00"));
	assert.deepEqual(proposalOf(reason), PROPOSAL);
	// 理由を付けた押し直し（override）では通らない。確認した移動が要る
	assert.equal(reason.canOverride, false);
	refuse(frozen(), phone("n", "19:00", 4, { override: "店長の判断" }), "moves_unconfirmed", now("15:00"));
});

test("確認した場合だけ登録し、移した内容が履歴と変更の一覧に残る。1 回の操作で元に戻せる", () => {
	const before = frozen();
	const ctx = now("15:00", { batchId: "b1" });
	const { state, events } = run(before, confirmed(), ctx);
	assert.deepEqual([tablesOf(state, "n"), tablesOf(state, "a")], [["A"], ["B"]]);
	assert.equal(state.reservations.n.lockKind, "none");
	// 自動の席割りではなく、確認したスタッフの操作として残す
	const moved = events.find((event) => event.entityId === "a")!;
	assert.deepEqual([moved.kind, moved.actor, moved.batchId], ["table_moved", ctx.actor, "b1"]);
	assert.deepEqual(
		diffSinceReview(state).map(({ reservationId, kind, from, to }) => [
			reservationId,
			kind,
			from?.tableIds,
			to?.tableIds,
		]),
		[
			["a", "moved", ["A"], ["B"]],
			["n", "added", undefined, ["A"]],
		],
	);
	const undone = run(state, { type: "batch.undo", batchId: "b1" }, now("15:01", { batchEvents: events })).state;
	assert.deepEqual(tablesOf(undone, "a"), ["A"]);
	assert.deepEqual(diffSinceReview(undone), []);
});

test("席を空けるために移した予約を、後から固定・到着・着席にしたら、登録を元に戻しても元の卓へ移さない", () => {
	const undo: LedgerCommand = { type: "batch.undo", batchId: "b1" };
	/** command で a を B へ移し、a に step を行った後の台帳と、元に戻すときの条件 */
	const after = (before: LedgerState, command: LedgerCommand, step: LedgerCommand) => {
		const { state, events } = run(before, command, now("15:00", { batchId: "b1" }));
		assert.deepEqual(tablesOf(state, "a"), ["B"]);
		return { state: play(state, [step, now("16:00")]), ctx: now("16:01", { batchEvents: events }) };
	};
	const open = play(
		store({ tables: [table("A", 1, 4), table("B", 1, 2)], state: { groups: [] } }),
		on("a", "19:00", 2, "A"),
	);
	// 確定後にスタッフが確認した移動と、確定前の自動の移動の両方
	for (const [before, command] of [
		[frozen(), confirmed()],
		[open, ask()],
	] as const) {
		for (const step of [
			{ type: "seating.lock", reservationId: "a", lock: "table" },
			{ type: "reservation.mark", id: "a", mark: "arrived", isOn: true },
			act("a", "seat"),
		] as const) {
			const { state, ctx } = after(before, command, step);
			refuse(state, undo, "batch_changed", ctx);
		}
		// 連絡先などの変更だけなら、席は戻せる
		const note = after(before, command, { type: "reservation.update", id: "a", changes: { staffNote: "窓側" } });
		assert.deepEqual(tablesOf(run(note.state, undo, note.ctx).state, "a"), ["A"]);
	}
});

test("空席の一覧で、席の移動が必要な時刻を、満席・そのまま入る時刻と区別する", () => {
	const state = frozen();
	const query = { nowMs: NOW, partySize: 4 };
	const at = (minute: number, input: Partial<Parameters<typeof slotsOf>[1]> = {}, of = state) =>
		slotsOf(of, { ...query, channel: "staff", proposesMoves: true, ...input }).slots.find(
			(slot) => slot.minute === minute,
		)!;
	const [seven, nine] = [19 * 60, 21 * 60];
	assert.deepEqual([at(seven).isAvailable, at(seven).reason, at(seven).moveProposal], [false, "full", PROPOSAL]);
	assert.deepEqual([at(nine).isAvailable, at(nine).moveProposal], [true, null]);
	// B も埋まっていれば行き先が無い
	const full = at(seven, {}, frozen([on("b", "19:00", 2, "B")]));
	assert.deepEqual([full.reason, full.moveProposal], ["full", null]);
	// 予約の登録ではない画面・ネット予約・AI・店の端末がすべて切れている間には、案を出さない
	for (const input of [
		{ proposesMoves: false },
		{ channel: "web" },
		{ channel: "ai" },
		{ channel: "media" },
		{ isStoreOffline: true },
	] as const) {
		assert.deepEqual([at(seven, input).reason, at(seven, input).moveProposal], ["full", null], JSON.stringify(input));
	}
});

test("移すのは、来店の 60 分前までの、固定も着席もしていない予約だけ", () => {
	refuse(frozen(), ask(), "moves_unconfirmed", now("18:00"));
	refuse(frozen(), ask(), "full", staff({ nowMs: hm("18:00") + 1 }));
	refuse(frozen(), confirmed(), "moves_changed", staff({ nowMs: hm("18:00") + 1 }));
	// 店が «来店の直前» をもっと長く決めていれば、そちらを守る
	refuse(frozen([], { lockMinutesBeforeStart: 90 }), ask(), "full", now("18:00"));
	refuse(frozen([], { autoAssignEnabled: false }), ask(), "full", now("15:00"));

	const lock: LedgerCommand = { type: "seating.lock", reservationId: "a", lock: "table" };
	const arrived: LedgerCommand = { type: "reservation.mark", id: "a", mark: "arrived", isOn: true };
	for (const step of [lock, arrived, act("a", "seat")]) {
		const state = play(frozen(), [step, now("16:00")]);
		assert.equal(proposalOf(refuse(state, ask(), "full", now("16:00"))), undefined);
		assert.equal(proposalOf(refuse(state, confirmed(), "moves_changed", now("16:00"))), null);
	}
});

test("確認した内容と台帳が違っていれば登録せず、案を出し直す", () => {
	const later = now("15:10");
	const change = (changes: object): LedgerCommand => ({ type: "reservation.update", id: "a", changes });
	// 移す予約の時刻が変わった。案も新しい時刻で出し直す
	const retimed = play(frozen(), [change({ startMs: hm("19:30") }), later]);
	const reason = refuse(retimed, confirmed(), "moves_changed", later);
	assert.deepEqual(proposalOf(reason)?.moves[0].startMs, hm("19:30"));
	assert.ok(run(retimed, confirmed(proposalOf(reason)!), later).ok);
	// 行き先が埋まった。もう案が無い
	const taken = play(frozen(), [on("b", "19:00", 2, "B"), later]);
	const gone = refuse(taken, confirmed(), "moves_changed", later);
	assert.ok(gone.code === "moves_changed" && gone.details.moveProposal === null && !gone.details.isOpen);
	// 移す予約が取り消され、移さずに入るようになった。確認した内容とは違うので登録しない
	const cancelled = play(frozen(), [act("a", "cancel"), later]);
	const open = refuse(cancelled, confirmed(), "moves_changed", later);
	assert.ok(open.code === "moves_changed" && open.details.moveProposal === null && open.details.isOpen);
	assert.ok(run(cancelled, ask(), later).ok);
	// 確認していない卓へは移さない
	refuse(frozen(), confirmed({ tableIds: ["B"], moves: PROPOSAL.moves }), "moves_changed", later);
	refuse(
		frozen(),
		confirmed({ ...PROPOSAL, moves: [{ ...PROPOSAL.moves[0], reservationId: "x" }] }),
		"moves_changed",
		later,
	);
});

test("確認した内容に関係のない変更では、確認をやり直させない", () => {
	const tables = [table("A", 1, 4), table("B", 1, 2), table("C", 1, 2)];
	const state = play(store({ tables, state: { groups: [] } }), on("a", "19:00", 2, "A"), on("c", "17:00", 2, "C"), [
		{ type: "day.freeze" },
		system({ nowMs: NOW }),
	]);
	const first = proposalOf(refuse(state, ask(), "moves_unconfirmed", now("15:00")))!;
	assert.deepEqual(first.moves[0].to, ["C"]);
	// 名前とメモの変更と、別の卓の予約。いま案を作り直すと行き先が変わる（C の前の空きが長くなる）
	const changed = play(
		state,
		[{ type: "reservation.update", id: "a", changes: { staffNote: "窓側" } }, now("15:05")],
		[act("c", "cancel"), now("15:05")],
		[on("b", "17:00", 2, "B"), now("15:05")],
	);
	assert.deepEqual(proposalOf(refuse(changed, ask(), "moves_unconfirmed", now("15:06")))!.moves[0].to, ["B"]);
	const after = run(changed, confirmed(first), now("15:06")).state;
	assert.deepEqual([tablesOf(after, "a"), tablesOf(after, "n")], [["C"], ["A"]]);
});

test("ネット予約・AI の予約・仮押さえでは、確定の後に席を移さない", () => {
	for (const channel of ["web", "ai"] as const) {
		const ctx = guest({ nowMs: NOW, channel });
		refuse(frozen(), web("n", "19:00", 4), "full", ctx);
		refuse(frozen(), web("n", "19:00", 4, { confirmedMoves: PROPOSAL }), "invalid_input", ctx);
	}
	// スタッフの権限で動く AI も、移す内容を見て確認したことにはならない
	const ai = now("15:00", { actor: { kind: "store_ai", id: "m", name: "AI" } });
	refuse(frozen(), ask(), "full", ai);
	refuse(frozen(), confirmed(), "invalid_input", ai);
	refuse(frozen(), phone("n", "19:00", 4, { hold: true }), "full", now("15:00"));
	refuse(frozen(), confirmed(PROPOSAL, { hold: true }), "invalid_input", now("15:00"));
	refuse(frozen(), confirmed(PROPOSAL, { tableIds: ["B"] }), "invalid_input", now("15:00"));
	// 提携サイトの予約は断れないので、席を移さずに未配置で残す
	const { decision } = reconcile(frozen(), web("n", "19:00", 4), staff({ nowMs: NOW, channel: "media" }));
	assert.ok(decision.ok);
	assert.deepEqual([tablesOf(decision.state, "a"), tablesOf(decision.state, "n")], [["A"], []]);
});

test("通信が切れている間は移さない。後から届いた登録は、席を移さずに未配置で残す", () => {
	const offline = now("15:00", { isOffline: true });
	refuse(frozen(), ask(), "full", offline);
	refuse(frozen(), confirmed(), "moves_offline", offline);
	refuse(frozen(), confirmed(), "moves_offline", now("15:00", { isStoreOffline: true }));

	const replay = now("15:30", { occurredMs: NOW, isReplay: true });
	const { decision, outcome, code } = reconcile(frozen(), confirmed(), replay);
	assert.ok(decision.ok);
	assert.deepEqual([outcome, code], ["conflict", "unassigned"]);
	assert.deepEqual([tablesOf(decision.state, "a"), tablesOf(decision.state, "n")], [["A"], []]);
	assert.deepEqual(openInbox(decision.state), ["overlap:unassigned"]);
});

test("席を移しても残る理由（来店組数の上限など）は、確認の後に店舗の判断を求める", () => {
	const state = frozen([], { arrivalMaxGroups: 1 });
	const reason = refuse(state, confirmed(), "arrival_limit", now("15:00"));
	assert.equal(reason.canOverride, true);
	const { state: after, warnings } = run(state, confirmed(PROPOSAL, { override: "店長の判断" }), now("15:00"));
	assert.deepEqual([tablesOf(after, "a"), warnings.map((warning) => warning.code)], [["B"], ["arrival_limit"]]);
});

test("キャンセル待ちから予約にするときも、確認すれば移せる", () => {
	const state = play(frozen(), [
		{
			type: "waitlist.add",
			entry: { id: "w", kind: "cancellation", partySize: 4, guestName: "待つ客" },
		},
		now("15:00"),
	]);
	const { type: _type, ...reservation } = confirmed() as Extract<LedgerCommand, { type: "reservation.create" }>;
	const book = (extra: object): LedgerCommand => ({
		type: "waitlist.book",
		id: "w",
		reservation: { ...reservation, ...extra },
	});
	refuse(state, book({ confirmedMoves: null }), "moves_unconfirmed", now("15:00"));
	const after = run(state, book({}), now("15:00")).state;
	assert.deepEqual([tablesOf(after, "a"), tablesOf(after, "n"), after.waitlist.w.status], [["B"], ["A"], "booked"]);
});

test("無作為の台帳で、示した案をそのまま確認すると、示したとおりに登録される", () => {
	let seed = 7;
	const next = (max: number) => {
		seed = (seed * 48271) % 2147483647;
		return seed % max;
	};
	let accepted = 0;
	let refused = 0;
	for (let round = 0; round < 250; round++) {
		const tables = [
			...Array.from({ length: 4 }, (_, i) => table(`F${i}`, 1, 4)),
			...Array.from({ length: 3 }, (_, i) => table(`P${i}`, 1, 2)),
			table("C", 1, 5, { seatTypeId: "bar", isShared: true, priority: 900 }),
		];
		const groups = [{ id: "G", name: "連結", tableIds: ["F0", "F1"], minParty: 5, maxParty: 8, priority: 200 }];
		let state = store({ tables, state: { groups } });
		const time = () => `${17 + next(5)}:${["00", "15", "30", "45"][next(4)]}`;
		const attempt = (command: LedgerCommand, ctx = now("15:00")) => {
			const result = decide(state, command, ctx);
			if (result.ok) state = result.state;
			return result;
		};
		for (let i = 0; i < 18; i++) attempt(phone(`r${i}`, time(), 1 + next(5)), now("12:00"));
		// 卓の決まっていない予約のぶんも、席を残したまま案を作る
		attempt({ type: "seating.unassign", reservationId: `r${next(18)}` }, now("12:00"));
		attempt({ type: "day.freeze", override: "auto" }, system({ nowMs: NOW }));
		for (let i = 0; i < 12; i++) {
			const command = phone(`n${i}`, time(), 1 + next(6)) as Extract<LedgerCommand, { type: "reservation.create" }>;
			const result = decide(state, command, now("15:00"));
			const proposal = result.ok ? null : proposalOf(result.reason);
			if (!proposal) continue;
			const before = state;
			// 半分は、確認している間にほかの操作が入る
			const hasChange = next(2) === 0;
			if (hasChange) attempt(next(2) === 0 ? phone(`x${i}`, time(), 1 + next(4)) : act(`r${next(18)}`, "cancel"));
			const answer = decide(state, { ...command, confirmedMoves: proposal }, now("15:00"));
			if (!answer.ok) {
				refused++;
				assert.ok(hasChange && answer.reason.code === "moves_changed", JSON.stringify(answer.reason));
				continue;
			}
			accepted++;
			assertConsistent(answer.state);
			assert.deepEqual([...tablesOf(answer.state, command.id)].sort(), [...proposal.tableIds].sort());
			// 示した予約だけが、示した卓へ移る
			const moved = Object.keys(state.reservations).filter(
				(id) => tablesOf(state, id).join() !== tablesOf(answer.state, id).join(),
			);
			assert.deepEqual(moved.sort(), proposal.moves.map((move) => move.reservationId).sort());
			for (const { reservationId, from, to } of proposal.moves) {
				assert.deepEqual(tablesOf(before, reservationId), from);
				assert.deepEqual(tablesOf(answer.state, reservationId), to);
			}
			state = answer.state;
		}
	}
	assert.ok(accepted > 100 && refused > 10, `登録 ${accepted}・出し直し ${refused}`);
});
