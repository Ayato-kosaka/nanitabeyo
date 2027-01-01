import { test } from "node:test";
import assert from "node:assert/strict";
import { isSettled } from "../settled";
import type { InboxItem, LedgerState } from "../types";
import { act, hm, openInbox, phone, play, staff, store, system, table, run } from "./fixture";

/** T1 の先の組が退店予定を過ぎても着席中で、後の組と重なっている。ほかの卓は空いていない */
function clashing(): LedgerState {
	const tables = [table("T1", 1, 2), table("T2", 1, 2)];
	const base = play(
		store({ tables, settings: { autoAssignEnabled: false } }),
		phone("first", "17:00", 2, { tableIds: ["T1"] }),
		phone("next", "19:00", 2, { tableIds: ["T1"] }),
		phone("other", "19:00", 2, { tableIds: ["T2"] }),
		[act("first", "seat"), staff({ nowMs: hm("17:00") })],
	);
	return run(
		base,
		{ type: "reservation.extend", id: "first", endMs: hm("19:30"), onConflict: "force" },
		system({ nowMs: hm("19:15") }),
	).state;
}
const late = (batchId?: string) => staff({ nowMs: hm("19:20"), ...(batchId && { batchId }) });
const itemsOf = (state: LedgerState) => Object.values(state.inbox).filter((item) => item.status === "open");
const withItem = (state: LedgerState, item: Partial<InboxItem>): LedgerState => ({
	...state,
	inbox: {
		...state.inbox,
		x: {
			id: "x",
			kind: "delivery_failed",
			status: "open",
			reservationId: null,
			payload: {},
			createdMs: hm("10:00"),
			handledBy: null,
			handledMs: null,
			handledName: null,
			...item,
		} as InboxItem,
	},
});

test("席の重複は、着席していない後の組に付ける。相手は先に着席している組", () => {
	const [item, ...rest] = itemsOf(clashing());
	assert.equal(rest.length, 0);
	assert.deepEqual([item.kind, item.reservationId, item.payload.reservationIds], ["overlap", "next", ["first"]]);
});

test("延長を続けても、同じ予約の席の重複は 1 件のまま増えない", () => {
	const again = run(
		clashing(),
		{ type: "reservation.extend", id: "first", endMs: hm("19:45"), onConflict: "force" },
		system({ nowMs: hm("19:30") }),
	).state;
	assert.deepEqual(openInbox(again), ["overlap:overlapped"]);
});

test("先の組が退店すると、席の重複は対応済みになる。退店を元に戻すと、未対応に戻る", () => {
	const left = run(clashing(), act("first", "leave"), late("leave"));
	assert.deepEqual(openInbox(left.state), []);
	const undo = staff({ nowMs: hm("19:20"), batchEvents: left.events });
	const back = run(left.state, { type: "batch.undo", batchId: "leave" }, undo).state;
	assert.deepEqual(openInbox(back), ["overlap:overlapped"]);
});

test("後の組の卓を変更するか、予約を取り消すと、席の重複は対応済みになる", () => {
	const free = run(clashing(), act("other", "cancel"), late()).state;
	assert.deepEqual(openInbox(free), ["overlap:overlapped"]);
	const moved = run(free, { type: "seating.assign", reservationId: "next", tableIds: ["T2"] }, late()).state;
	assert.deepEqual(openInbox(moved), []);
	assert.deepEqual(openInbox(run(clashing(), act("next", "cancel"), late()).state), []);
});

test("重複したまま後の組も着席すると、席の重複は残る。どちらかが退店すると対応済みになる", () => {
	const seat = { ...act("next", "seat"), onConflict: "force" as const };
	const both = run(clashing(), seat, late()).state;
	assert.deepEqual(openInbox(both), ["overlap:overlapped"]);
	assert.deepEqual(itemsOf(both)[0].payload.reservationIds, ["first"]);
	for (const id of ["first", "next"]) {
		assert.deepEqual(openInbox(run(both, act(id, "leave"), late()).state), [], id);
	}
});

test("来店の前の通知の未達は、来店・着席・取り消しで対応済みになる。取り消しの通知の未達は残る", () => {
	const booked = play(store(), phone("a", "19:00"));
	const failed = (messageKind: string) =>
		withItem(booked, { reservationId: "a", payload: { code: "call_guest", messageKind } });
	for (const action of ["seat", "cancel", "no_show"] as const) {
		const nowMs = hm("19:20");
		for (const kind of ["reminder", "confirmed", "changed"]) {
			assert.equal(
				run(failed(kind), act("a", action), staff({ nowMs })).state.inbox.x.status,
				"done",
				`${kind} ${action}`,
			);
		}
		assert.equal(run(failed("cancelled"), act("a", action), staff({ nowMs })).state.inbox.x.status, "open", action);
	}
});

test("重複の可能性は、相手の予約を取り消すと対応済みになる。相手がほかの日にあるときは残す", () => {
	const booked = play(store(), phone("a", "19:00"), phone("b", "19:15"));
	const pair = (id: string) =>
		withItem(booked, { kind: "duplicate", reservationId: "a", payload: { code: "same_phone", reservationIds: [id] } });
	assert.equal(run(pair("b"), act("b", "cancel")).state.inbox.x.status, "done");
	assert.equal(run(pair("elsewhere"), act("b", "cancel")).state.inbox.x.status, "open");
});

test("別の日の予約の席の重複は、相手がそろっているときだけ判定する。ブロックした卓は判定しない (#2393)", () => {
	// 翌日の台帳に、別の日から動かす予約と一緒に、前の日の予約が入っている
	const clash = clashing();
	const [{ id, payload }] = itemsOf(clash);
	const nextDay: LedgerState = { ...clash, serviceDate: "2099-01-01", blocks: {} };
	const settledIn = (state: LedgerState, over: Partial<InboxItem> = {}) =>
		isSettled(state, { ...clash.inbox[id], ...over });
	assert.equal(settledIn(nextDay), false, "まだ重なっている");
	const cancelled = { ...nextDay.reservations.first, status: "cancelled" as const };
	const isFree = { ...nextDay, reservations: { ...nextDay.reservations, first: cancelled } };
	assert.equal(settledIn(isFree), true);
	const { first: _first, ...without } = isFree.reservations;
	assert.equal(settledIn({ ...isFree, reservations: without }), false, "相手を読み込んでいない");
	assert.equal(settledIn(isFree, { payload: { ...payload, code: "table_blocked" } }), false);
});
