import { test } from "node:test";
import assert from "node:assert/strict";
import { reconcile } from "../merge";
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

test("重複したまま同じ卓を割り当て直しても、席の重複は残る。空いた卓へ移すと対応済みになる (#2405)", () => {
	const assign = (tableIds: string[], onConflict: "overlap" | "force") =>
		({ type: "seating.assign", reservationId: "next", tableIds, onConflict }) as const;
	for (const onConflict of ["overlap", "force"] as const) {
		const again = run(clashing(), assign(["T1"], onConflict), late()).state;
		assert.deepEqual(openInbox(again), ["overlap:overlapped"], onConflict);
		assert.deepEqual(itemsOf(again)[0].payload.reservationIds, ["first"]);
	}
	const free = run(clashing(), act("other", "cancel"), late()).state;
	assert.deepEqual(openInbox(run(free, assign(["T2"], "overlap"), late()).state), []);
});

test("ほかの予約の卓へ、重ねて割り当てると、席の重複の知らせが残る (#2405)", () => {
	const tables = [table("T1", 1, 2), table("T2", 1, 2)];
	const base = play(
		store({ tables, settings: { autoAssignEnabled: false } }),
		phone("a", "19:00", 2, { tableIds: ["T1"] }),
		phone("b", "19:30", 2, { tableIds: ["T2"] }),
		phone("c", "17:30", 2, { tableIds: ["T2"] }),
	);
	const command = { type: "seating.assign", reservationId: "b", tableIds: ["T1"], onConflict: "force" } as const;
	assert.deepEqual(openInbox(run(base, command).state), ["overlap:overlapped"]);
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

/** «折り返し連絡として登録する» で受け、接続の回復後に席が決まった予約 */
const promised = () => play(store(), phone("p", "19:00", 2, { needsCallback: true }));

test("折り返し連絡として受けた予約は、席が決まっても、電話した記録が付くまで要対応に残る (#2368)", () => {
	const state = promised();
	assert.equal(state.seats.p!.length, 1);
	assert.deepEqual(openInbox(state), ["delivery_failed:callback"]);
	const [item] = itemsOf(state);
	assert.equal(item!.reservationId, "p");
	const changed = run(state, { type: "reservation.update", id: "p", changes: { partySize: 3 } }).state;
	assert.deepEqual(openInbox(changed), ["delivery_failed:callback"]);
	const done = run(changed, { type: "inbox.resolve", id: item!.id }).state.inbox[item!.id]!;
	assert.deepEqual([done.status, done.handledName], ["done", "店の人"]);
});

test("ふつうの予約と、空席がある時刻の仮予約には、折り返しの連絡を残さない (#2368)", () => {
	assert.deepEqual(openInbox(play(store(), phone("p", "19:00"), phone("q", "19:00", 2, { needsCallback: false }))), []);
});

test("折り返しの連絡は、お客様が来店・キャンセルした後は閉じ、店舗の都合のキャンセルでは残す (#2368)", () => {
	const after = (action: string, extra: object = {}) =>
		openInbox(run(promised(), act("p", action, extra), staff({ nowMs: hm("19:30") })).state);
	assert.deepEqual(after("seat"), []);
	assert.deepEqual(after("no_show"), []);
	assert.deepEqual(after("cancel", { cancelledBy: "guest" }), []);
	assert.deepEqual(after("cancel", { cancelledBy: "store" }), ["delivery_failed:callback"]);
});

test("折り返しの連絡は、席が決まらない場合も卓を変えた場合も、切断中の端末と同じ ID で作る (#2368)", () => {
	const callbackOf = (state: LedgerState) =>
		itemsOf(state)
			.filter(({ payload }) => payload.code === "callback")
			.map(({ id }) => id);
	const ids = () => {
		let count = 0;
		return staff({ isReplay: true, newId: () => `new-${++count}` });
	};
	const command = phone("p", "19:00", 2, { tableIds: ["T1"], needsCallback: true });
	const onDevice = callbackOf(run(store(), command, ids()).state);
	assert.equal(onDevice.length, 1);
	const taken = phone("first", "19:00", 2, { tableIds: ["T1"] });
	for (const { tables, code } of [
		{ tables: [table("T1", 1, 2), table("T2", 1, 2)], code: "table_moved" },
		{ tables: [table("T1", 1, 2)], code: "unassigned" },
	]) {
		const merged = reconcile(play(store({ tables }), taken), command, ids());
		assert.ok(merged.decision.ok);
		assert.equal(merged.code, code);
		assert.deepEqual(callbackOf(merged.decision.state), onDevice, code);
	}
});
