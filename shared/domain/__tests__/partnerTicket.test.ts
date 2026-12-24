import test from "node:test";
import assert from "node:assert/strict";
import {
	NEW_RESERVATION,
	applyTicket,
	planTicket,
	type SentState,
	type StoredTicket,
	type TicketLookup,
	type TicketState,
	type TicketTarget,
} from "../partnerTicket";
import { applyPatch } from "../ledger/patch";
import type { LedgerState } from "../ledger/types";
import type { ReservationStatus } from "../reservationStatus";
import { act, assertConsistent, hm, phone, play, staff, store, table, tablesOf } from "../ledger/__tests__/fixture";

// ---- 規則だけ（台帳の姿を作り物で渡す） ----

const TABLE_MAP = { p1: "T1", p2: "T2", p3: "T3" };
type World = { reservations?: TicketTarget[]; seated?: string[]; siblings?: SentState[] };
const target = (
	id: string,
	status: ReservationStatus,
	tableIds: string[],
	extra: Partial<TicketTarget> = {},
): TicketTarget => ({
	id,
	status,
	tableIds,
	partySize: 2,
	billAmount: null,
	isWalkIn: false,
	...extra,
});
const lookup = ({ reservations = [], seated = [], siblings = [] }: World): TicketLookup => ({
	tableMap: TABLE_MAP,
	candidates: (tableIds) =>
		reservations
			.filter(
				(r) => ["confirmed", "no_show", "seated"].includes(r.status) && r.tableIds.some((id) => tableIds.includes(id)),
			)
			.map((r) => r.id),
	load: (id) => reservations.find((r) => r.id === id),
	occupiedByOther: (tableIds) => tableIds.some((id) => seated.includes(id)),
	siblings: () => siblings,
});
const ticket = (
	sequence: number,
	status: TicketState["status"],
	posTableIds: string[],
	extra: Partial<TicketState> = {},
): TicketState => ({
	sequence,
	occurredMs: hm("19:00"),
	status,
	posTableIds,
	partySize: 2,
	...extra,
});
function plan(stored: StoredTicket | null, incoming: TicketState, world: World) {
	const result = planTicket(stored, incoming, lookup(world));
	if (!("ops" in result)) throw new Error(result.outcome);
	const line = result.ops.map((op) => {
		if (op.op === "action") return op.action;
		if (op.op === "set_tables") return `tables:${op.tableIds.join("+")}${op.allowOverlap ? "!" : ""}`;
		if (op.op === "set_party") return `party:${op.partySize}`;
		if (op.op === "set_bill") return `bill:${op.billAmount}`;
		return op.op === "release" ? `release:${op.reservationId}` : op.op;
	});
	return { ...result, line };
}
/** 1 通目を受けたあとの控え */
const opened = (
	posTableIds: string[],
	reservationId: string,
	status: TicketState["status"] = "open",
): StoredTicket => ({
	lastSequence: 1,
	lastHash: "1",
	lastState: { status, posTableIds, partySize: 2 },
	reservationId,
});

test("1. 予約が 1 件に決まれば自動で結んで来店", () => {
	const result = plan(null, ticket(1, "open", ["p1"]), { reservations: [target("a", "confirmed", ["T1"])] });
	assert.deepEqual([result.outcome, result.line, result.ticket.reservationId], ["applied", ["seat"], "a"]);
});
test("2. 予約が 2 件なら飛び込みで受けて確認に回す", () => {
	const world = { reservations: [target("a", "confirmed", ["T1"]), target("b", "confirmed", ["T1"])] };
	const result = plan(null, ticket(1, "open", ["p1"]), world);
	assert.deepEqual([result.outcome, result.reviews], ["needs_review", ["reservation_ambiguous"]]);
	assert.deepEqual(
		[result.line, result.ticket.reservationId],
		[["create_walk_in", "tables:T1", "party:2"], NEW_RESERVATION],
	);
});
test("3. 飛び込みと明示されたら予約を探さない", () => {
	const world = { reservations: [target("a", "confirmed", ["T1"])] };
	const result = plan(null, ticket(1, "open", ["p1"], { reservationId: null }), world);
	assert.deepEqual([result.outcome, result.line[0]], ["applied", "create_walk_in"]);
});
test("4. 同じ知らせの再送は何も変えない / 5. 同じ番号で中身が違えば相手の誤り / 6. 会計の後に届いた古い着席は捨てる", () => {
	const world = lookup({ reservations: [target("a", "confirmed", ["T1"])] });
	const first = planTicket(null, ticket(5, "paid", ["p1"]), world);
	assert.ok("ops" in first);
	const again = { status: "paid", posTableIds: ["p1"], occurredMs: hm("19:00"), partySize: 2, sequence: 5 } as const;
	assert.deepEqual(planTicket(first.ticket, again, world), { outcome: "duplicate" });
	assert.deepEqual(planTicket(first.ticket, ticket(5, "closed", ["p1"]), world), { outcome: "sequence_conflict" });
	assert.deepEqual(planTicket(first.ticket, ticket(4, "open", ["p1"]), world), { outcome: "stale" });
});
test("7. 着席が届かず会計だけ届いても、来店を経て会計済みになる", () => {
	const world = { reservations: [target("a", "confirmed", ["T1"])] };
	assert.deepEqual(plan(null, ticket(3, "paid", ["p1"], { totalAmount: 8000 }), world).line, [
		"bill:8000",
		"seat",
		"pay",
	]);
});
test("8. 最後の 1 通だけで退店と卓の移動まで追い付く", () => {
	const world = { reservations: [target("a", "seated", ["T1"])] };
	assert.deepEqual(plan(opened(["p1"], "a"), ticket(9, "closed", ["p2"]), world).line, ["tables:T2", "leave"]);
});
test("9. 台帳で卓を移した後の POS の会計は、卓を戻さない", () => {
	const world = { reservations: [target("a", "seated", ["T3"])] };
	assert.deepEqual(plan(opened(["p1"], "a"), ticket(2, "paid", ["p1"]), world).line, ["pay"]);
});
test("10. 台帳で退店済みにした後の会計は、退店のまま（金額だけを写す）", () => {
	const world = { reservations: [target("a", "left", ["T1"])] };
	assert.deepEqual(
		plan(opened(["p1"], "a"), ticket(2, "paid", ["p2"], { totalAmount: 5000, partySize: 3 }), world).line,
		["bill:5000"],
	);
});
test("11. 会計の取り消しで来店へ戻る / 12. 戻す卓に次の客がいれば、戻さず確認に回す", () => {
	const reservations = [target("a", "left", ["T1"])];
	const stored = opened(["p1"], "a", "closed");
	assert.deepEqual(plan(stored, ticket(2, "open", ["p1"]), { reservations }).line, ["undo_leave"]);
	const taken = plan(stored, ticket(2, "open", ["p1"]), { reservations, seated: ["T1"] });
	assert.deepEqual([taken.line, taken.reviews], [[], ["reopen_but_table_taken"]]);
});
test("13. 対応づいていない卓でも止めない", () => {
	const result = plan(null, ticket(1, "open", ["p9"]), {});
	assert.deepEqual(
		[result.outcome, result.reviews, result.line],
		["needs_review", ["table_not_mapped"], ["create_walk_in", "party:2"]],
	);
});
test("14. 予約の伝票の取り消しは、予約を «確定» に戻す / 15. 飛び込みの伝票の取り消しは、来店ごと消す", () => {
	const stored = opened(["p1"], "a");
	assert.deepEqual(plan(stored, ticket(2, "void", ["p1"]), { reservations: [target("a", "paid", ["T1"])] }).line, [
		"undo_pay",
		"undo_seat",
	]);
	const walkIn = [target("a", "seated", ["T1"], { isWalkIn: true })];
	assert.deepEqual(plan(stored, ticket(2, "void", ["p1"]), { reservations: walkIn }).line, ["delete"]);
	assert.deepEqual(plan(null, ticket(1, "void", ["p1"]), {}).line, []);
});
test("16. 後から予約を選んでも結べる（仮に作った飛び込みは消える）", () => {
	const world = { reservations: [target("w", "seated", ["T1"], { isWalkIn: true }), target("a", "confirmed", ["T1"])] };
	const result = plan(opened(["p1"], "w"), ticket(2, "open", ["p1"], { reservationId: "a" }), world);
	assert.deepEqual([result.line, result.ticket.reservationId], [["release:w", "seat"], "a"]);
	const unknown = plan(opened(["p1"], "w"), ticket(2, "open", ["p1"], { reservationId: "z" }), world);
	assert.deepEqual([unknown.line, unknown.reviews, unknown.ticket.reservationId], [[], ["reservation_not_found"], "w"]);
});
test("17. 台帳で先に来店を押した席に伝票が付く / 18. ノーショーにした後で客が来ても受けられる", () => {
	const seated = plan(null, ticket(1, "open", ["p1"]), { reservations: [target("a", "seated", ["T1"])] });
	assert.deepEqual([seated.line, seated.ticket.reservationId], [[], "a"]);
	assert.deepEqual(plan(null, ticket(1, "open", ["p1"]), { reservations: [target("a", "no_show", ["T1"])] }).line, [
		"undo_no_show",
		"seat",
	]);
});
test("19. 予約の 2 卓のうち 1 卓で伝票を開いても、もう 1 卓を空けない / 20. 予約と違う卓に座ったら、実際の卓に合わせる", () => {
	const reservations = [target("a", "confirmed", ["T1", "T2"])];
	assert.deepEqual(plan(null, ticket(1, "open", ["p1"]), { reservations }).line, ["seat"]);
	const moved = ticket(1, "open", ["p3"], { reservationId: "a" });
	assert.deepEqual(plan(null, moved, { reservations }).line, ["tables:T3", "seat"]);
	const busy = plan(null, moved, { reservations, seated: ["T3"] });
	assert.deepEqual([busy.line, busy.reviews], [["tables:T3!", "seat"], ["table_occupied"]]);
});
test("21. 2 枚の伝票の 1 枚が会計済みでも来店中 / 22. 最後の 1 枚が会計済みになれば会計済み・金額は合計", () => {
	const reservations = [target("a", "seated", ["T1"])];
	const other = (status: SentState["status"]): SentState[] => [
		{ status, posTableIds: ["p1"], partySize: 2, totalAmount: 3000 },
	];
	const paid = ticket(2, "paid", ["p1"], { totalAmount: 5000, partySize: 1 });
	assert.deepEqual(plan(opened(["p1"], "a"), paid, { reservations, siblings: other("open") }).line, ["bill:8000"]);
	assert.deepEqual(plan(opened(["p1"], "a"), paid, { reservations, siblings: other("paid") }).line, [
		"bill:8000",
		"pay",
	]);
});
test("23. 余分に開けた伝票の取り消しは、来店を取り消さない", () => {
	const siblings: SentState[] = [{ status: "open", posTableIds: ["p1"], partySize: 2 }];
	assert.deepEqual(
		plan(opened(["p1"], "a"), ticket(2, "void", ["p1"]), { reservations: [target("a", "seated", ["T1"])], siblings })
			.line,
		[],
	);
});
test("24. 台帳で結び直した後の POS の会計は、結び先を戻さない", () => {
	const world = { reservations: [target("a", "confirmed", ["T1"]), target("b", "seated", ["T1"])] };
	// POS は前から «予約 a» と送っている。台帳で人が b へ結び直した
	const stored: StoredTicket = {
		...opened(["p1"], "b"),
		lastState: { status: "open", posTableIds: ["p1"], partySize: 2, reservationId: "a" },
	};
	const result = plan(stored, ticket(2, "paid", ["p1"], { reservationId: "a" }), world);
	assert.deepEqual([result.line, result.ticket.reservationId], [["pay"], "b"]);
});

// ---- 本物の台帳に当てる ----

const pos = (time: string) => staff({ nowMs: hm(time), actor: { kind: "pos", id: null, name: null } });
let count = 0;
function send(state: LedgerState, stored: StoredTicket | null, incoming: TicketState, time: string, linked = {}) {
	const options = { tableMap: { ...TABLE_MAP, p4: "T4" }, linked };
	const result = applyTicket(state, stored, { ...incoming, occurredMs: hm(time) }, options, pos(time), {
		id: `walk-${++count}`,
		code: `W${count}`,
	});
	if (!("decision" in result)) throw new Error(result.outcome);
	assert.deepEqual(applyPatch(state, result.decision.patch), result.decision.state);
	assertConsistent(result.decision.state);
	return { ...result, state: result.decision.state };
}

test("台帳: 予約の客を通し、卓を移し、会計し、退店するまで", () => {
	const base = play(store(), phone("a", "19:00", 2, { tableIds: ["T1"] }));
	const open = send(base, null, ticket(1, "open", ["p1"]), "18:55");
	assert.deepEqual([open.state.reservations.a.status, open.ticket.reservationId], ["seated", "a"]);
	const moved = send(open.state, open.ticket, ticket(2, "open", ["p3"], { partySize: 3 }), "19:20");
	assert.deepEqual([tablesOf(moved.state, "a"), moved.state.reservations.a.partySize], [["T3"], 3]);
	const paid = send(moved.state, moved.ticket, ticket(3, "paid", ["p3"], { partySize: 3, totalAmount: 9800 }), "20:40");
	assert.deepEqual([paid.state.reservations.a.status, paid.state.reservations.a.billAmount], ["paid", 9800]);
	const closed = send(
		paid.state,
		paid.ticket,
		ticket(4, "closed", ["p3"], { partySize: 3, totalAmount: 9800 }),
		"20:45",
	);
	assert.equal(closed.state.reservations.a.status, "left");
	assert.deepEqual(closed.reviews, []);
});

test("台帳: 飛び込み（入口は POS）。予約の入っている卓に座ったら、予約のほうが動く", () => {
	const base = play(store(), phone("a", "20:30", 2, { tableIds: ["T1"], lockTable: false }));
	const open = send(base, null, ticket(1, "open", ["p1"]), "19:00");
	const id = open.ticket.reservationId!;
	assert.deepEqual(
		[open.state.reservations[id].source, tablesOf(open.state, id), tablesOf(open.state, "a")],
		["pos", ["T1"], ["T2"]],
	);
	// 誤って開けた伝票
	const gone = send(open.state, open.ticket, ticket(2, "void", ["p1"]), "19:01");
	assert.equal(gone.state.reservations[id].status, "deleted");
});

test("台帳: 途中が全部抜けて最後の 1 通だけ届いた・ほかの客が座っている卓で開いた・卓の対応が無い", () => {
	const base = play(store(), phone("a", "19:00", 2, { tableIds: ["T1"] }));
	const last = ticket(8, "closed", ["p1"], { partySize: 4, totalAmount: 100 });
	const only = send(base, null, last, "20:50");
	assert.deepEqual([only.state.reservations.a.status, only.state.reservations.a.partySize], ["left", 4]);
	const timed = send(base, null, { ...last, openedMs: hm("19:05") }, "20:50").state.reservations.a;
	assert.deepEqual([timed.status, timed.seatedMs, timed.leftMs], ["left", hm("19:05"), hm("20:50")]);

	const seated = play(base, [act("a", "seat"), staff({ nowMs: hm("19:00") })]);
	const doubled = send(seated, null, ticket(1, "open", ["p1"], { reservationId: null }), "19:30");
	const items = Object.values(doubled.state.inbox).filter((item) => item.kind === "pos_match");
	assert.deepEqual([doubled.outcome, items[0].payload.code], ["needs_review", "table_occupied"]);

	const unknown = send(base, null, ticket(1, "open", ["p9"]), "19:00");
	assert.deepEqual([unknown.outcome, unknown.reviews], ["needs_review", ["table_not_mapped"]]);
	assert.equal(unknown.state.reservations[unknown.ticket.reservationId!].status, "seated");
});

test("台帳: 満席でも受けて、台帳が受けられないときは理由つきで人に見せる", () => {
	const one = store({ tables: [table("T1", 1, 2)] });
	const full = play(one, phone("a", "19:00", 2, { tableIds: ["T1"] }), [
		act("a", "seat"),
		staff({ nowMs: hm("19:00") }),
	]);
	const extra = send(full, null, ticket(1, "open", ["p1"], { reservationId: null }), "19:10");
	assert.equal(extra.state.seats[extra.ticket.reservationId!][0].allowOverlap, true);
	// 翌朝の時刻の伝票が、前の日の台帳に当てられた
	const refused = send(one, null, ticket(1, "open", ["p1"]), "30:00");
	assert.deepEqual(
		[refused.outcome, refused.reviews, refused.reason?.code],
		["needs_review", ["not_applied"], "wrong_service_date"],
	);
	assert.equal(refused.ticket.reservationId, null);
	assert.equal(Object.values(refused.state.inbox)[0].payload.code, "not_applied");
});

test("途中の知らせがいくつ抜けても・順番が入れ替わっても、最後の 1 通が届けば同じ姿になる", () => {
	// 予約は POS で選んである。選ばないと、最初に届いた 1 通の卓から探すので、移った後の卓しか届かなければ結べない
	const base = play(store(), phone("a", "19:00", 2, { tableIds: ["T1"] }));
	const steps: [string, TicketState][] = [
		["19:00", ticket(1, "open", ["p1"])],
		["19:10", ticket(2, "open", ["p1"], { partySize: 3 })],
		["19:20", ticket(3, "open", ["p3"], { partySize: 3 })],
		["20:20", ticket(4, "paid", ["p3"], { partySize: 3, totalAmount: 9000 })],
		["20:22", ticket(5, "open", ["p3"], { partySize: 3, totalAmount: 9000 })],
		["20:30", ticket(6, "paid", ["p3"], { partySize: 3, totalAmount: 9500 })],
		["20:40", ticket(7, "closed", ["p3"], { partySize: 3, totalAmount: 9500 })],
	];
	const results = new Set<string>();
	for (let mask = 0; mask < 64; mask++) {
		let state = base;
		let stored: StoredTicket | null = null;
		const chosen = steps.filter((_, i) => i === 6 || (mask >> i) & 1);
		// 奇数の回は、最後の 1 つ前の知らせが最後のあとに届く
		if (mask % 2 && chosen.length > 1) chosen.push(chosen.splice(chosen.length - 2, 1)[0]);
		for (const [time, incoming] of chosen) {
			const options = { tableMap: TABLE_MAP, linked: {} };
			const message = { ...incoming, occurredMs: hm(time), openedMs: hm("19:00"), reservationId: "a" };
			const result = applyTicket(state, stored, message, options, pos("21:00"), { id: `w${mask}`, code: "W" });
			if (!("decision" in result)) continue;
			stored = result.ticket;
			state = result.decision.state;
			assertConsistent(state);
		}
		const { status, partySize, billAmount, seatedMs, leftMs } = state.reservations.a;
		results.add(
			JSON.stringify([
				status,
				partySize,
				billAmount,
				seatedMs,
				leftMs,
				Object.keys(state.reservations),
				tablesOf(state, "a"),
			]),
		);
	}
	assert.deepEqual([...results], [JSON.stringify(["left", 3, 9500, hm("19:00"), hm("20:40"), ["a"], ["T3"]])]);
});
