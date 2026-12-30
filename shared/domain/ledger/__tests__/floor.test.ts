import test from "node:test";
import assert from "node:assert/strict";
import { Draft } from "../draft";
import { dueCommands } from "../clock";
import type { LedgerCommand } from "../commands";
import { decide } from "../decide";
import { diffSinceReview, summarizeDay } from "../select";
import type { InboxItem, LedgerEvent, LedgerState } from "../types";
import { act, guest, hm, openInbox, phone, play, refuse, run, staff, store, table, tablesOf, web } from "./fixture";

const assign = (reservationId: string, tableIds: string[], extra: object = {}): LedgerCommand =>
	({ type: "seating.assign", reservationId, tableIds, ...extra }) as LedgerCommand;

test("卓を動かすと固定され、自動配席に戻されない。印を外せば自由になる", () => {
	const base = play(store(), phone("a", "19:00"));
	const { state, events } = run(base, assign("a", ["T3"]));
	assert.deepEqual([state.reservations.a.lockKind, state.reservations.a.lockReason], ["table", "moved_by_staff"]);
	assert.equal(events[0].kind, "table_moved");
	assert.deepEqual(
		[events[0].changes.seats.from, events[0].changes.lockKind],
		[base.seats.a, { from: "none", to: "table" }],
	);
	const free = run(state, { type: "seating.lock", reservationId: "a", lock: "none" }).state;
	assert.deepEqual([free.reservations.a.lockKind, free.reservations.a.lockReason], ["none", null]);
	assert.equal(run(base, assign("a", ["T3"], { lock: false })).state.reservations.a.lockKind, "none");
});

test("時刻と卓を同時に動かせる。営業時間の外へは理由が要る", () => {
	const base = play(store(), phone("a", "19:00"));
	const { state } = run(base, assign("a", ["T2"], { startMs: hm("20:00") }));
	assert.deepEqual(
		[state.reservations.a.startMs, state.reservations.a.endMs, tablesOf(state, "a")],
		[hm("20:00"), hm("22:00"), ["T2"]],
	);
	refuse(base, assign("a", ["T2"], { startMs: hm("23:00") }), "outside_hours");
	run(base, assign("a", ["T2"], { startMs: hm("23:00"), override: "延長営業" }));
});

test("座っている客の席移動は、移った時刻から新しい卓を使う（それまでの組とはぶつからない）", () => {
	const base = play(
		store({ tables: [table("T1", 1, 2), table("T2", 1, 2)] }),
		phone("a", "17:00", 2, { tableIds: ["T1"] }),
		phone("b", "17:00", 2, { tableIds: ["T2"] }),
		[act("a", "seat"), staff({ nowMs: hm("17:00") })],
		[act("b", "seat"), staff({ nowMs: hm("17:00") })],
		[act("b", "leave"), staff({ nowMs: hm("18:00") })],
	);
	const { state } = run(base, assign("a", ["T2"]), staff({ nowMs: hm("18:05") }));
	assert.deepEqual(state.seats.a[0], {
		tableId: "T2",
		startMs: hm("18:05"),
		endMs: hm("19:00"),
		isBlocking: true,
		allowOverlap: false,
	});
	refuse(state, { type: "seating.unassign", reservationId: "a" }, "not_editable");
});

test("2 組の卓を入れ替える。人数が入らない入れ替えは理由が要る", () => {
	const base = play(
		store(),
		phone("a", "19:00", 2, { tableIds: ["T1"] }),
		phone("b", "19:30", 4, { tableIds: ["T3"] }),
	);
	const swap = { type: "seating.swap", reservationIds: ["a", "b"] } as const;
	refuse(base, swap, "over_capacity");
	const { state, events } = run(base, { ...swap, override: "椅子を足す" });
	assert.deepEqual([tablesOf(state, "a"), tablesOf(state, "b")], [["T3"], ["T1"]]);
	assert.equal(events.length, 2);
});

test("自動配席の案: 1 件でも前提が変わっていれば、どれも当てない", () => {
	const base = play(
		store(),
		phone("a", "19:00", 2, { tableIds: ["T3"], lockTable: false }),
		phone("b", "19:00", 2, { tableIds: ["T4"], lockTable: false }),
	);
	const plan: LedgerCommand = {
		type: "seating.apply_plan",
		moves: [
			{ reservationId: "a", from: ["T3"], to: ["T4"] },
			{ reservationId: "b", from: ["T4"], to: ["T3"] },
		],
	};
	const { state } = run(base, plan);
	assert.deepEqual(
		[tablesOf(state, "a"), tablesOf(state, "b"), state.reservations.a.lockKind],
		[["T4"], ["T3"], "none"],
	);
	const moved = play(base, assign("b", ["T2"]));
	assert.deepEqual(refuse(moved, plan, "plan_stale").details, { reservationIds: ["b"] });
});

test("卓を使えなくする: 予約があれば知らせ、動かすか、分かって残すかを選ぶ", () => {
	const base = play(store(), phone("a", "19:00", 2, { tableIds: ["T1"], lockTable: false }));
	const block = (onConflict?: string, tableId: string | null = "T1"): LedgerCommand =>
		({
			type: "block.add",
			blocks: [{ id: "x", tableId, startMs: hm("18:00"), endMs: hm("20:00") }],
			reason: "修理",
			onConflict,
		}) as LedgerCommand;
	assert.deepEqual(refuse(base, block(), "blocks_reservations").details, { reservationIds: ["a"] });
	const moved = run(base, block("displace")).state;
	assert.deepEqual([tablesOf(moved, "a"), moved.blocks.x.reason], [["T2"], "修理"]);
	refuse(moved, phone("b", "19:00", 2, { tableIds: ["T1"] }), "table_blocked");
	assert.deepEqual(tablesOf(run(moved, phone("b", "19:00", 2)).state, "b"), ["C"]);
	// 店じゅうを止めると行き先が無い
	refuse(base, block("displace", null), "not_movable");
	assert.deepEqual(openInbox(run(base, block("force", null)).state), ["overlap:table_blocked"]);
	const removed = run(moved, { type: "block.remove", ids: ["x"] }).state;
	assert.deepEqual(removed.blocks, {});
	refuse(removed, { type: "block.remove", ids: ["x"] }, "not_found");
});

test("お通しする: 目の前にいるお客様には、使用不可の時間帯は警告だけで通し、前のお客様が滞在中の卓は断る", () => {
	const base = play(store(), phone("a", "19:00", 2, { tableIds: ["T1"] }));
	const seat = act("a", "seat");
	const blocks = [{ id: "x", tableId: "T1", startMs: hm("18:00"), endMs: hm("20:00") }];
	const blocked = play(base, { type: "block.add", blocks, onConflict: "force" });
	const { state, warnings } = run(blocked, seat, staff({ nowMs: hm("19:00") }));
	assert.deepEqual(
		[state.reservations.a.status, tablesOf(state, "a"), warnings.map((warning) => warning.code)],
		["seated", ["T1"], ["table_blocked"]],
	);
	const walkIn: LedgerCommand = { type: "walk_in.seat", id: "w", code: "W", partySize: 2, tableIds: ["T1"] };
	const occupied = run(base, { ...walkIn, durationMinutes: 60 }, staff({ nowMs: hm("17:30") })).state;
	assert.deepEqual(refuse(occupied, seat, "table_occupied", staff({ nowMs: hm("18:20") })).details, {
		tableIds: ["T1"],
		reservationIds: ["w"],
		suggestion: null,
	});
});

test("担当の卓: 1 つの卓は同じ時間帯で 1 人だけ", () => {
	const set = (
		id: string,
		staffId: string,
		tableIds: string[],
		servicePeriodId: string | null = null,
	): LedgerCommand => ({
		type: "section.set",
		id,
		staffId,
		servicePeriodId,
		tableIds,
	});
	const base = play(store(), set("s1", "佐藤", ["T1", "T2"]), set("s2", "鈴木", ["T2", "T3"]));
	assert.deepEqual([base.sections.s1.tableIds, base.sections.s2.tableIds], [["T1"], ["T2", "T3"]]);
	const lunch = play(base, set("s3", "佐藤", ["T3"], "lunch"));
	assert.deepEqual(lunch.sections.s2.tableIds, ["T2", "T3"]);
	assert.equal(play(base, set("s1", "佐藤", [])).sections.s1, undefined);
});

test("締め: 未配置が残っていれば聞く。締めたあとは今ある予約を動かさず、空いた卓にだけ入れる", () => {
	const base = play(
		store({ tables: [table("T2", 1, 2), table("T4", 1, 4)] }),
		phone("a", "19:00", 2, { tableIds: ["T4"], lockTable: false }),
	);
	const loose = play(base, { type: "seating.unassign", reservationId: "a" });
	assert.equal(refuse(loose, { type: "day.freeze" }, "unassigned_remaining").canOverride, true);
	const frozen = run(base, { type: "day.freeze" }).state;
	assert.equal(frozen.day?.state, "frozen");
	// 席を移せば入るが、確認なしには移さない（#2302）
	refuse(frozen, phone("b", "19:00", 4), "moves_unconfirmed");
	assert.deepEqual(tablesOf(run(frozen, phone("b", "19:00", 2)).state, "b"), ["T2"]);
	assert.deepEqual(tablesOf(run(base, phone("b", "19:00", 4)).state, "b"), ["T4"]);
	// 店の人が «動かす» と決めれば、締めたあとでも動く
	assert.deepEqual(
		tablesOf(run(frozen, phone("b", "19:00", 4, { tableIds: ["T4"], onConflict: "displace" })).state, "a"),
		["T2"],
	);
	refuse(frozen, { type: "day.freeze" }, "day_state");
	assert.equal(run(frozen, { type: "day.unfreeze" }).state.day?.state, "open");
});

test("前に確かめてから変わった所だけを並べる", () => {
	const base = play(store(), phone("a", "19:00"), phone("b", "20:00"), phone("c", "21:00"), { type: "day.freeze" });
	const now = play(
		base,
		assign("a", ["T3"]),
		act("b", "cancel"),
		{ type: "reservation.update", id: "c", changes: { partySize: 1 } },
		phone("d", "18:00"),
	);
	assert.deepEqual(
		diffSinceReview(now).map((change) => [change.reservationId, change.kind]),
		[
			["d", "added"],
			["a", "moved"],
			["b", "removed"],
			["c", "resized"],
		],
	);
	assert.deepEqual(diffSinceReview(base), []);
	// 締めたあとの変更を «確かめた» にすると、固めたまま差が 0 に戻る。元に戻すと、また出る
	const { state: reviewed, events } = run(now, { type: "day.review" });
	assert.equal(reviewed.day?.state, "frozen");
	assert.deepEqual(diffSinceReview(reviewed), []);
	const undone = run(
		reviewed,
		{ type: "batch.undo", batchId: events[0].batchId },
		staff({ batchEvents: events }),
	).state;
	assert.equal(diffSinceReview(undone).length, 4);
	refuse(store(), { type: "day.review" }, "day_state");
});

test("自動で固めるか、店長が確かめてから固めるかを切り替えられる", () => {
	const { state, events } = run(store(), { type: "day.freeze_mode", mode: "manual_confirm" });
	assert.equal(state.settings.freezeMode, "manual_confirm");
	const back = run(state, { type: "batch.undo", batchId: events[0].batchId }, staff({ batchEvents: events })).state;
	assert.equal(back.settings.freezeMode, store().settings.freezeMode);
});

test("1 日を閉じる: 残っている組を聞き、集計を残す。閉じたあとの追加には理由が要る", () => {
	const night = staff({ nowMs: hm("24:00") });
	const base = play(
		store(),
		phone("a", "19:00", 2),
		[web("b", "19:00", 3), guest()],
		phone("c", "20:00", 4),
		[act("a", "seat"), staff({ nowMs: hm("19:00") })],
		[act("a", "leave", { billAmount: 8000 }), staff({ nowMs: hm("21:00") })],
		[act("b", "seat"), staff({ nowMs: hm("19:00") })],
		{ type: "waitlist.add", entry: { id: "w", kind: "walk_in", partySize: 2, guestName: "待つ人" } },
	);
	assert.deepEqual(refuse(base, { type: "day.close" }, "open_reservations", night).details, {
		seatedIds: ["b"],
		confirmedIds: ["c"],
	});
	const { state } = run(base, { type: "day.close", leaveSeated: true, markNoShow: true }, night);
	assert.deepEqual(state.day?.report, {
		groups: 2,
		covers: 5,
		walkIns: 0,
		noShows: 1,
		cancelled: 0,
		salesAmount: 8000,
		billedGroups: 1,
		bySource: { phone: { groups: 1, covers: 2 }, store_page: { groups: 1, covers: 3 } },
	});
	assert.deepEqual(
		[state.reservations.b.status, state.reservations.c.status, state.waitlist.w.status],
		["left", "no_show", "expired"],
	);
	assert.deepEqual(summarizeDay(state), state.day?.report);
	refuse(state, phone("z", "21:30"), "day_state", staff({ nowMs: hm("24:00") }));
	assert.equal(run(state, { type: "day.reopen" }).state.day?.report, null);
	// まだ来る時刻になっていない予約があるうちは閉じられない
	refuse(
		base,
		{ type: "day.close", leaveSeated: true, markNoShow: true },
		"open_reservations",
		staff({ nowMs: hm("19:30") }),
	);
});

test("待ち: 順番の番号・呼び出しの期限・着席・予約にする・帰った", () => {
	const add = (id: string, kind: "walk_in" | "cancellation", extra: object = {}): LedgerCommand => ({
		type: "waitlist.add",
		entry: { id, kind, partySize: 2, guestName: "待つ人", ...extra },
	});
	const base = play(store(), add("w1", "walk_in"), add("w2", "walk_in"), add("w3", "cancellation"));
	assert.deepEqual([base.waitlist.w1.ticketNo, base.waitlist.w2.ticketNo, base.waitlist.w3.ticketNo], [1, 2, null]);
	const called = run(base, { type: "waitlist.notify", id: "w1" }).state;
	assert.deepEqual([called.waitlist.w1.status, called.waitlist.w1.offerExpiresMs], ["notified", hm("12:15")]);
	const seated = run(
		called,
		{ type: "walk_in.seat", id: "r1", code: "R1", partySize: 2, waitlistId: "w1" },
		staff({ nowMs: hm("17:00") }),
	).state;
	assert.deepEqual([seated.waitlist.w1.status, seated.waitlist.w1.reservationId], ["seated", "r1"]);
	refuse(seated, { type: "waitlist.close", id: "w1", status: "left" }, "waitlist_closed");
	// 呼ばれた人は、ネットの締切（1 時間前）を過ぎていても予約にできる
	const booking = { ...(web("r2", "19:00") as Extract<LedgerCommand, { type: "reservation.create" }>) };
	const soon = guest({ nowMs: hm("18:30") });
	refuse(base, { type: "waitlist.book", id: "w3", reservation: booking }, "too_late", soon);
	const offered = play(base, [{ type: "waitlist.notify", id: "w3" }, staff({ nowMs: hm("18:25") })]);
	const booked = run(offered, { type: "waitlist.book", id: "w3", reservation: booking }, soon).state;
	assert.deepEqual([booked.waitlist.w3.status, booked.reservations.r2.status], ["booked", "confirmed"]);
	refuse(base, add("w4", "walk_in", { guestName: " " }), "invalid_input");
});

test("キャンセル待ち: 空いた席を期限まで押さえて知らせ、客が受ければ決まる。受けなければ手放す", () => {
	const small = store({ tables: [table("T1", 1, 2)], settings: { webConfirmMode: "request" } });
	const waiting = play(small, [
		{
			type: "waitlist.add",
			entry: { id: "w", kind: "cancellation", partySize: 2, guestName: "待つ人", guestPhoneE164: "+819000000001" },
		},
		guest(),
	]);
	const notify = (reservationId: string, time = "19:00"): LedgerCommand => ({
		type: "waitlist.notify",
		id: "w",
		offer: { reservationId, code: reservationId.toUpperCase(), startMs: hm(time) },
	});
	const offered = run(waiting, notify("r1")).state;
	assert.deepEqual(
		[offered.reservations.r1.status, offered.reservations.r1.holdExpiresMs, offered.reservations.r1.guestName],
		["hold", hm("12:15"), "待つ人"],
	);
	assert.deepEqual([tablesOf(offered, "r1"), offered.waitlist.w.reservationId], [["T1"], "r1"]);
	// 押さえている間は、ほかの客には満席
	refuse(offered, web("x", "19:00"), "full", guest());

	const accepted = run(offered, { type: "waitlist.accept", id: "w" }, guest({ nowMs: hm("12:05") })).state;
	assert.deepEqual([accepted.reservations.r1.status, accepted.waitlist.w.status], ["confirmed", "booked"]);
	refuse(accepted, { type: "waitlist.accept", id: "w" }, "waitlist_closed", guest());

	const moved = run(offered, notify("r2", "20:00")).state;
	assert.deepEqual([moved.reservations.r1.status, moved.reservations.r2.status], ["cancelled", "hold"]);
	const left = run(offered, { type: "waitlist.close", id: "w", status: "left" }, guest()).state;
	assert.deepEqual([left.reservations.r1.status, left.waitlist.w.status], ["cancelled", "left"]);
	run(left, web("x", "19:00"), guest());
	// 期限が来たら、席も待ちも片付く
	const due = dueCommands(offered, hm("12:16")).map(
		({ command, dueMs }) => [command, staff({ nowMs: dueMs })] as const,
	);
	const expired = play(offered, ...due.map(([command, ctx]) => [command, ctx] as [LedgerCommand, typeof ctx]));
	assert.deepEqual([expired.reservations.r1.status, expired.waitlist.w.status], ["cancelled", "expired"]);
	refuse(waiting, { type: "waitlist.accept", id: "w" }, "waitlist_closed", guest());
});

test("ネット受付を止める・戻す。受信箱は先に片付けた人の名前が残る", () => {
	const paused = run(store(), { type: "reception.pause", untilMs: hm("20:00") });
	assert.deepEqual([paused.patch[0].table, paused.events[0].kind], ["store_settings", "paused"]);
	refuse(paused.state, web("a", "21:00"), "web_closed", guest());
	run(run(paused.state, { type: "reception.pause", untilMs: null }).state, web("a", "21:00"), guest());
	refuse(store(), { type: "reception.pause", untilMs: hm("11:00") }, "invalid_input");

	const booked = run(store(), web("a", "19:00"), guest()).state;
	const id = Object.keys(booked.inbox)[0];
	const done = run(booked, { type: "inbox.resolve", id }).state;
	const other = staff({ actor: { kind: "staff", id: "staff-2", name: "別の人" } });
	assert.deepEqual(run(done, { type: "inbox.resolve", id }, other).patch, []);
	assert.equal(done.inbox[id].handledName, "店の人");
	const again = run(done, { type: "inbox.reopen", id });
	assert.deepEqual([again.state.inbox[id].status, again.state.inbox[id].handledName], ["open", null]);
	assert.deepEqual(run(again.state, { type: "inbox.reopen", id }).patch, []);
});

test("キャンセル待ちの受付を止めると、客は入れず、店の人は入れられる", () => {
	const off = run(store(), { type: "waitlist.reception", isOn: false });
	assert.deepEqual(off.patch, [{ table: "store_settings", op: "update", set: { waitlistEnabled: false } }]);
	const add = (id: string): LedgerCommand => ({
		type: "waitlist.add",
		entry: { id, kind: "cancellation", partySize: 2, guestName: "待つ人" },
	});
	refuse(off.state, add("w1"), "waitlist_closed", guest());
	run(off.state, add("w1"));
	run(play(off.state, { type: "waitlist.reception", isOn: true }), add("w1"), guest());
});

/** command を当ててから batch.undo で戻した姿 */
function undone(state: LedgerState, command: LedgerCommand, ctx = staff()) {
	const applied = run(state, command, ctx);
	const undo = run(
		applied.state,
		{ type: "batch.undo", batchId: ctx.batchId },
		staff({ nowMs: ctx.nowMs, batchEvents: applied.events }),
	);
	return { applied, undo };
}
const visible = (state: LedgerState) => ({
	seats: state.seats,
	courseLines: state.courseLines,
	blocks: state.blocks,
	sections: state.sections,
	settings: state.settings,
	reservations: Object.fromEntries(
		Object.entries(state.reservations).map(
			([id, { lockNo, updatedMs, ...rest }]) => (void lockNo, void updatedMs, [id, rest]),
		),
	),
});

test("まとめて元に戻す: 動かした相手も一緒に元の卓へ戻る", () => {
	const base = play(
		store({ tables: [table("T2", 1, 2), table("T4", 1, 4)] }),
		phone("a", "19:00", 2, { tableIds: ["T4"], lockTable: false }),
	);
	const commands: LedgerCommand[] = [
		{ type: "reservation.update", id: "a", changes: { startMs: hm("20:00"), partySize: 3, staffNote: "メモ" } },
		assign("a", ["T2"]),
		act("a", "cancel"),
		{ type: "seating.unassign", reservationId: "a" },
		{ type: "section.set", id: "s", staffId: "佐藤", servicePeriodId: null, tableIds: ["T2"] },
		{ type: "block.add", blocks: [{ id: "x", tableId: "T2", startMs: hm("18:00"), endMs: hm("20:00") }] },
		{ type: "reception.pause", untilMs: hm("20:00") },
	];
	for (const command of commands) {
		const { undo } = undone(base, command);
		assert.deepEqual(visible(undo.state), visible(base), command.type);
		assert.ok(undo.events.every((event) => event.kind === "undone"));
	}
	// 新しい予約は «誤登録» になり、どいてもらった予約は元の卓へ戻る
	const { undo } = undone(base, phone("b", "19:00", 4));
	assert.deepEqual([undo.state.reservations.b.status, tablesOf(undo.state, "a")], ["deleted", ["T4"]]);
});

test("戻す前に別の人が変えていたら、その項目を返す。partial なら戻せる所だけ戻す", () => {
	const base = play(store(), phone("a", "19:00"));
	const ctx = staff();
	const moved = run(
		base,
		{ type: "reservation.update", id: "a", changes: { startMs: hm("20:00"), staffNote: "メモ" } },
		ctx,
	);
	const later = play(moved.state, { type: "reservation.update", id: "a", changes: { startMs: hm("21:00") } });
	const undo: LedgerCommand = { type: "batch.undo", batchId: ctx.batchId };
	const reason = refuse(later, undo, "batch_changed", staff({ batchEvents: moved.events }));
	assert.deepEqual(
		[...(reason.details as { items: readonly { fields: readonly string[] }[] }).items[0].fields].sort(),
		["endMs", "seats", "startMs"],
	);
	const partial = run(later, { ...undo, partial: true }, staff({ batchEvents: moved.events })).state;
	assert.deepEqual([partial.reservations.a.startMs, partial.reservations.a.staffNote], [hm("21:00"), null]);
	refuse(later, undo, "batch_not_found");
	// 戻す先の卓がもう埋まっている
	const cancelCtx = staff();
	const cancelled = run(base, act("a", "cancel"), cancelCtx);
	const taken = play(cancelled.state, phone("b", "19:00", 2, { tableIds: ["T1"] }));
	refuse(
		taken,
		{ type: "batch.undo", batchId: cancelCtx.batchId },
		"table_occupied",
		staff({ batchEvents: cancelled.events }),
	);
});

test("着席で片付いた知らせは、担当者の氏名が API の行と違っていても、着席と一緒に戻る", () => {
	const booked = play(store(), phone("a", "19:00", 2, { tableIds: ["T1"] }));
	const overlap: InboxItem = {
		id: "i",
		kind: "overlap",
		reservationId: "a",
		payload: { code: "table_blocked" },
		status: "open",
		handledBy: null,
		handledName: null,
		handledMs: null,
		createdMs: hm("17:00"),
	};
	const base = { ...booked, inbox: { i: overlap } };
	const ctx = staff({ nowMs: hm("19:00") });
	const seated = run(base, act("a", "seat"), ctx);
	assert.equal(seated.state.inbox.i.status, "done");
	const undo: LedgerCommand = { type: "batch.undo", batchId: ctx.batchId };
	const back = (inbox: LedgerState["inbox"]) =>
		run({ ...seated.state, inbox }, undo, staff({ nowMs: hm("19:01"), batchEvents: seated.events })).state;
	const renamed = back({ i: { ...seated.state.inbox.i, handledBy: "member-1", handledName: "別の表記" } });
	assert.deepEqual([renamed.reservations.a.status, renamed.inbox.i], ["confirmed", overlap]);
	assert.equal(back({}).reservations.a.status, "confirmed");
});

test("AI がまとめて変えた 5 件も、1 回で全部戻る", () => {
	const base = play(store(), phone("a", "19:00"), phone("b", "20:00"));
	const batchId = "ai-1";
	const events: LedgerEvent[] = [];
	let state = base;
	const steps: LedgerCommand[] = [
		{ type: "reservation.update", id: "a", changes: { partySize: 4 } },
		{ type: "reservation.update", id: "a", changes: { startMs: hm("19:30") } },
		assign("b", ["T2"]),
		act("b", "cancel"),
		{ type: "reservation.update", id: "a", changes: { staffNote: "誕生日" } },
	];
	for (const step of steps) {
		const result = decide(state, step, staff({ batchId, actor: { kind: "store_ai", id: null, name: "店の AI" } }));
		assert.ok(result.ok);
		events.push(...result.events);
		state = result.state;
	}
	const undo = run(state, { type: "batch.undo", batchId }, staff({ batchEvents: events }));
	assert.deepEqual(visible(undo.state), visible(base));
});

test("途中の台帳は、同じ行を何度変えても変更 1 つ・版 1 つにまとめる", () => {
	const base = play(store(), phone("a", "19:00"));
	const draft = new Draft(base, staff());
	draft.update("reservations", "a", { staffNote: "1" });
	draft.update("reservations", "a", { staffNote: "2" });
	draft.setSeats("a", ["T2"]);
	const { patch, state } = draft.finish();
	assert.equal(patch.length, 2);
	assert.equal(state.reservations.a.lockNo, 1);
	const same = new Draft(base, staff());
	same.update("reservations", "a", { staffNote: null });
	assert.deepEqual(same.finish().patch, []);
});
