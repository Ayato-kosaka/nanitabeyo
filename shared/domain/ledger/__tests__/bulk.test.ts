import test from "node:test";
import assert from "node:assert/strict";
import { planMoveMany } from "../bulk";
import type { LedgerCommand } from "../commands";
import type { LedgerState } from "../types";
import { act, hm, phone, play, refuse, run, staff, store, table, tablesOf } from "./fixture";

const NOW = staff().nowMs;
const plan = (state: LedgerState, input: Parameters<typeof planMoveMany>[1]) => planMoveMany(state, input, NOW);
const shift = (ids: string[], shiftMinutes = 30) => ({ ids, shiftMinutes });
const pair = () => store({ tables: [table("T1", 1, 4), table("T2", 1, 4), table("T3", 1, 4)] });

test("続けて座る 2 組をまとめて 30 分ずらす。卓は変わらず、1 回で元に戻る", () => {
	const base = play(
		pair(),
		phone("a", "17:00", 4, { tableIds: ["T1"] }),
		phone("b", "19:00", 4, { tableIds: ["T1"] }),
		phone("c", "19:00", 4, { tableIds: ["T2"] }),
	);
	const { command, moves, problems } = plan(base, shift(["a", "b"]));
	assert.deepEqual(problems, []);
	assert.deepEqual(
		moves.map((move) => [move.id, move.from.startMs, move.to.startMs, move.to.tableIds, move.isExtra]),
		[
			["a", hm("17:00"), hm("17:30"), ["T1"], false],
			["b", hm("19:00"), hm("19:30"), ["T1"], false],
		],
	);
	const { state, events } = run(base, command!);
	assert.deepEqual(
		[state.reservations.a.endMs, state.reservations.b.startMs, state.reservations.b.endMs, tablesOf(state, "b")],
		[hm("19:30"), hm("19:30"), hm("21:30"), ["T1"]],
	);
	assert.equal(new Set(events.map((event) => event.batchId)).size, 1);
	const back = run(
		state,
		{ type: "batch.undo", batchId: events[0].batchId },
		staff({ batchId: "undo", batchEvents: events }),
	).state;
	assert.deepEqual(
		[back.reservations.a.startMs, back.reservations.b.startMs, back.seats.a, back.seats.b],
		[hm("17:00"), hm("19:00"), base.seats.a, base.seats.b],
	);
});

test("ずらした先に別の組がいれば空いた卓へ。行き先が無ければ、どの組が入らないかを返して動かさない", () => {
	const base = play(
		pair(),
		phone("a", "17:00", 4, { tableIds: ["T1"] }),
		phone("x", "19:00", 4, { tableIds: ["T1"], lockTable: true }),
	);
	const { command, moves } = plan(base, shift(["a"]));
	assert.notDeepEqual(moves[0].to.tableIds, ["T1"]);
	assert.equal(run(base, command!).state.reservations.a.startMs, hm("17:30"));

	const full = play(
		base,
		phone("y", "19:00", 4, { tableIds: ["T2"], lockTable: true }),
		phone("z", "19:00", 4, { tableIds: ["T3"], lockTable: true }),
	);
	const blocked = plan(full, shift(["a"]));
	assert.equal(blocked.command, null);
	assert.deepEqual(blocked.problems, [{ id: "a", code: "full", canOverride: false }]);
});

test("使えなくなった卓に居る予約を、固定の印があっても全部ほかへ移す。座っている組は動かさない", () => {
	const base = play(
		pair(),
		phone("a", "18:00", 4, { tableIds: ["T1"], lockTable: true }),
		phone("b", "20:00", 2, { tableIds: ["T1"] }),
		phone("c", "18:00", 4, { tableIds: ["T2"] }),
	);
	const { command, moves, problems } = plan(base, { avoidTableIds: ["T1"] });
	assert.deepEqual(problems, []);
	assert.deepEqual(
		moves.map((move) => move.id),
		["a", "b"],
	);
	const { state, events } = run(base, command!);
	for (const id of ["a", "b", "c"]) assert.ok(!tablesOf(state, id).includes("T1"));
	assert.equal(state.reservations.a.lockKind, "none");
	assert.ok(events.every((event) => event.kind === "table_moved"));

	const seated = play(base, [act("a", "seat"), staff({ nowMs: hm("18:00") })]);
	assert.deepEqual(plan(seated, { ids: ["a"], avoidTableIds: ["T1"] }).problems, [
		{ id: "a", code: "not_movable", canOverride: false },
	]);
});

test("営業時間の外へずらすには理由が要る", () => {
	const base = play(pair(), phone("a", "19:00"));
	const { command, problems } = plan(base, shift(["a"], 240));
	assert.deepEqual(problems, [{ id: "a", code: "outside_hours", canOverride: true }]);
	refuse(base, command!, "outside_hours");
	const { state } = run(base, { ...command!, override: "貸切のあとに延長" } as LedgerCommand);
	assert.deepEqual(
		[state.reservations.a.startMs, state.reservations.a.overrideReason],
		[hm("23:00"), "貸切のあとに延長"],
	);
});

test("一覧を見せたあとに誰かが動かしていたら、全部やめる", () => {
	const base = play(pair(), phone("a", "17:00"), phone("b", "19:00"));
	const { command } = plan(base, shift(["a", "b"]));
	const moved = run(base, {
		type: "seating.assign",
		reservationId: "b",
		tableIds: tablesOf(base, "b")[0] === "T3" ? ["T2"] : ["T3"],
	}).state;
	refuse(moved, command!, "plan_stale");
});

test("卓の決まっていない予約は、時刻だけがずれる", () => {
	const base = play(pair(), phone("a", "17:00"), [{ type: "seating.unassign", reservationId: "a" }, staff()]);
	const { state } = run(base, plan(base, shift(["a"])).command!);
	assert.deepEqual([state.reservations.a.startMs, state.reservations.a.isUnassigned], [hm("17:30"), true]);
});
