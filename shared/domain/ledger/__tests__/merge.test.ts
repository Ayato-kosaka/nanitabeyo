import test from "node:test";
import assert from "node:assert/strict";
import type { LedgerCommand, ReservationChanges } from "../commands";
import { decide, type LedgerContext } from "../decide";
import { mergeField, reconcile, reconcileAll } from "../merge";
import { mergedReason } from "../merged";
import { applyPatch } from "../patch";
import type { LedgerEvent, LedgerState } from "../types";
import {
	act,
	assertConsistent,
	guest,
	hm,
	media,
	openInbox,
	phone,
	play,
	run,
	staff,
	store,
	table,
	tablesOf,
} from "./fixture";

const replay = (time: string, extra: Partial<LedgerContext> = {}) =>
	staff({ nowMs: hm("22:00"), occurredMs: hm(time), isReplay: true, ...extra });
const online = (time: string, extra: Partial<LedgerContext> = {}) => staff({ nowMs: hm(time), ...extra });

/** 合わせた結果を受け取り、台帳の辻褄も確かめる */
function merge(state: LedgerState, command: LedgerCommand, ctx: LedgerContext) {
	const before = JSON.stringify(state);
	const result = reconcile(state, command, ctx);
	assert.equal(JSON.stringify(state), before);
	const after = result.decision.ok ? result.decision.state : state;
	if (result.decision.ok) {
		assert.deepEqual(applyPatch(state, result.decision.patch), after);
		assertConsistent(after);
	}
	const patch = result.decision.ok ? result.decision.patch : [];
	const events = result.decision.ok ? result.decision.events : [];
	return { ...result, state: after, patch, events, line: `${result.outcome}:${result.code}` };
}
const update = (id: string, changes: ReservationChanges, seen: ReservationChanges, lockNo = 0): LedgerCommand => ({
	type: "reservation.update",
	id,
	changes,
	base: { lockNo, values: seen },
});
/** 別の端末の変更を先に当てて、履歴も返す */
function other(
	state: LedgerState,
	time: string,
	command: LedgerCommand,
	extra: Partial<LedgerContext> = {},
): { state: LedgerState; history: LedgerEvent[] } {
	const result = decide(state, command, online(time, extra));
	assert.ok(result.ok);
	return { state: result.state, history: [...result.events] };
}

const base = play(
	store(),
	phone("a", "19:00", 2, { details: { guestName: "客", staffNote: "窓側", allergies: ["えび"], tags: ["常連"] } }),
);

test("版が同じなら、そのまま当てる", () => {
	const result = merge(base, update("a", { partySize: 3 }, { partySize: 2 }), replay("12:30"));
	assert.deepEqual([result.line, result.state.reservations.a.partySize], ["applied:ok", 3]);
});

test("別々の項目を直した: 両方を生かす", () => {
	const now = other(base, "12:10", { type: "reservation.update", id: "a", changes: { partySize: 3 } });
	const result = merge(
		now.state,
		update("a", { staffNote: "個室希望" }, { staffNote: "窓側" }),
		replay("12:05", { history: now.history }),
	);
	assert.equal(result.line, "merged:fields_merged");
	assert.deepEqual([result.state.reservations.a.partySize, result.state.reservations.a.staffNote], [3, "個室希望"]);
});

test("同じ項目を別の値に直した: 後の操作を採り、採らなかった値を履歴と受信箱に残す", () => {
	const now = other(base, "12:10", { type: "reservation.update", id: "a", changes: { partySize: 3 } });
	const mine = update("a", { partySize: 4 }, { partySize: 2 });
	const later = merge(now.state, mine, replay("12:20", { history: now.history }));
	assert.deepEqual([later.line, later.state.reservations.a.partySize], ["conflict:field_conflict", 4]);
	const asked = Object.values(later.state.inbox)[0];
	assert.deepEqual(asked.payload.fields, [{ field: "partySize", kept: "mine", mine: 4, theirs: 3 }]);

	const earlier = merge(now.state, mine, replay("12:05", { history: now.history }));
	assert.deepEqual([earlier.line, earlier.state.reservations.a.partySize], ["conflict:field_conflict", 3]);
	const lost = earlier.events.find((event) => event.entity === "reservation");
	assert.deepEqual(lost?.changes, { lost: { from: null, to: { partySize: 4 } } });
	// 予約の行そのものは変わらないので、版も進まない
	assert.deepEqual(
		earlier.patch.map((op) => op.table),
		["inbox_items"],
	);
	// 同じ値に直していたなら、聞くことは無い
	assert.equal(
		merge(now.state, update("a", { partySize: 3 }, { partySize: 2 }), replay("12:20")).line,
		"merged:fields_merged",
	);
});

// #2364 保存がサーバーに届く前に自動の結び付けが確定すると、来店の履歴とアレルギーが別の顧客のものになっていた
test("自動で結び付けた顧客とは «ぶつかった» にせず、担当者が選んだ顧客を採る", () => {
	const system = (name: string) => ({ actor: { kind: "system", id: null, name } }) as const;
	const pick = (guestId: string | null) => ({ type: "reservation.update", id: "a", changes: { guestId } }) as const;
	const linked = other(base, "12:10", pick("g-auto"), system("guest_link"));
	const mine = update("a", { guestId: "g-mine", guestName: "山口" }, { guestId: null, guestName: "客" });
	for (const ctx of [replay, online]) {
		for (const time of ["12:05", "12:20"]) {
			const result = merge(linked.state, mine, ctx(time, { history: linked.history }));
			const { guestId, guestName } = result.state.reservations.a;
			assert.deepEqual([result.line, guestId, guestName], ["merged:fields_merged", "g-mine", "山口"]);
			assert.deepEqual(openInbox(result.state), []);
		}
	}

	// ほかの自動の処理と、ほかの人が選んだ顧客とは、これまでどおり押した順で決めて人に聞く
	for (const now of [
		other(base, "12:10", pick("g-other"), system("import")),
		other(linked.state, "12:15", pick("g-other")),
	]) {
		const history = [...(now.state.reservations.a.lockNo === 2 ? linked.history : []), ...now.history];
		const result = merge(now.state, mine, replay("12:05", { history }));
		assert.deepEqual([result.line, result.state.reservations.a.guestId], ["conflict:field_conflict", "g-other"]);
	}

	// ほかの人が顧客を外した後に自動で結び付いた。«後か» は、人どうしの押した順で決める
	const chosen = run(base, pick("g-old")).state;
	const cleared = other(chosen, "12:10", pick(null));
	const relinked = other(cleared.state, "12:30", pick("g-auto"), system("guest_link"));
	const history = [...cleared.history, ...relinked.history];
	const again = update("a", { guestId: "g-mine" }, { guestId: "g-old" }, 1);
	const picked = (time: string) => merge(relinked.state, again, replay(time, { history })).state.reservations.a.guestId;
	assert.deepEqual([picked("12:20"), picked("12:05")], ["g-mine", "g-auto"]);
});

test("個人情報がぶつかったとき、受信箱には値を入れない", () => {
	const now = other(base, "12:10", { type: "reservation.update", id: "a", changes: { guestName: "山田" } });
	const result = merge(
		now.state,
		update("a", { guestName: "山口" }, { guestName: "客" }),
		replay("12:20", { history: now.history }),
	);
	assert.equal(result.line, "conflict:field_conflict");
	assert.ok(!JSON.stringify(Object.values(result.state.inbox)).includes("山"));
	assert.equal(result.state.reservations.a.guestName, "山口");
});

test("メモは続けて残す・アレルギーは合わせて消さない・タグは足した分と外した分だけ", () => {
	const now = other(base, "12:10", {
		type: "reservation.update",
		id: "a",
		changes: { staffNote: "窓側 ケーキ持込", allergies: ["えび", "そば"], tags: ["常連", "誕生日"] },
	});
	const mine = update(
		"a",
		{ staffNote: "窓側 車いす", allergies: ["かに"], tags: ["記念日"] },
		{ staffNote: "窓側", allergies: ["えび"], tags: ["常連"] },
	);
	const result = merge(now.state, mine, replay("12:05", { history: now.history }));
	assert.equal(result.line, "merged:fields_merged");
	assert.equal(result.state.reservations.a.staffNote, "窓側 ケーキ持込\n窓側 車いす");
	assert.deepEqual(result.state.reservations.a.allergies, ["えび", "そば", "かに"]);
	assert.deepEqual(result.state.reservations.a.tags, ["誕生日", "記念日"]);
	// ほかの人が触っていなければ、間違えて入れたアレルギーを消せる
	assert.deepEqual(mergeField("allergies", ["えび"], ["えび"], [], false).value, []);
	assert.deepEqual(mergeField("answers", { q1: 1 }, { q1: 1, q2: 2 }, { q1: 3 }, true), {
		value: { q1: 3, q2: 2 },
		clash: null,
		isDropped: false,
	});
});

test("片方が «来店»、サイトや客から «取消»: 来店を採り、受信箱で確かめる", () => {
	const cancelled = run(base, act("a", "cancel"), media({ nowMs: hm("18:40") })).state;
	const arrived = merge(cancelled, act("a", "seat"), replay("18:55"));
	assert.equal(arrived.line, "conflict:arrived_after_cancel");
	assert.deepEqual(
		[arrived.state.reservations.a.status, arrived.state.reservations.a.cancelledBy, tablesOf(arrived.state, "a")],
		["seated", null, ["T1"]],
	);
	// 逆の順で届いても、座っている客は消えない
	const seated = run(base, act("a", "seat"), online("18:55")).state;
	for (const ctx of [media({ nowMs: hm("18:58") }), guest({ nowMs: hm("18:58") })]) {
		const late = merge(seated, act("a", "cancel"), ctx);
		assert.deepEqual([late.line, late.state.reservations.a.status], ["conflict:cancel_after_arrival", "seated"]);
	}
});

test("取消の間に卓が別の予約に渡っていたら、その予約のほうを動かす", () => {
	const cancelled = run(base, act("a", "cancel"), media({ nowMs: hm("18:00") })).state;
	const taken = play(cancelled, [phone("b", "19:00", 2, { tableIds: ["T1"], lockTable: false }), online("18:10")]);
	const result = merge(taken, act("a", "seat"), replay("18:55"));
	assert.deepEqual([tablesOf(result.state, "a"), tablesOf(result.state, "b")], [["T1"], ["T2"]]);
});

test("片方が «来店»、片方が «来なかった»: 来店を採る。キャンセル料を取っていたら知らせる", () => {
	const missed = run(base, act("a", "no_show"), online("19:30")).state;
	const seat = merge(missed, act("a", "seat"), replay("19:20"));
	assert.deepEqual([seat.line, seat.state.reservations.a.status], ["merged:arrival_wins", "seated"]);
	const seated = run(base, act("a", "seat"), online("19:20")).state;
	assert.deepEqual(merge(seated, act("a", "no_show"), replay("19:30")).line, "merged:arrival_wins");
	const charged = { ...missed, reservations: { a: { ...missed.reservations.a, paymentStatus: "fee_paid" as const } } };
	const paid = merge(charged, act("a", "seat"), replay("19:20"));
	assert.deepEqual([paid.line, openInbox(paid.state)], ["conflict:fee_after_arrival", ["payment:fee_after_arrival"]]);
});

test("2 台とも «来店» を押した: 1 回分にして、早いほうの時刻を残す", () => {
	const seated = run(base, act("a", "seat"), online("19:05")).state;
	const earlier = merge(seated, act("a", "seat"), replay("19:01"));
	assert.deepEqual([earlier.line, earlier.state.reservations.a.seatedMs], ["merged:already_done", hm("19:01")]);
	assert.deepEqual(merge(seated, act("a", "seat"), replay("19:09")).patch, []);
	const elsewhere = merge(seated, act("a", "seat", { tableIds: ["T4"] }), replay("19:06"));
	assert.equal(elsewhere.line, "conflict:field_conflict");
});

test("状態は進んだほうを採る。抜けた段は埋め、戻さない", () => {
	const left = merge(base, act("a", "leave", { billAmount: 7000 }), replay("20:30"));
	const r = left.state.reservations.a;
	assert.deepEqual(
		[left.line, r.status, r.seatedMs, r.leftMs, r.billAmount],
		["applied:ok", "left", hm("20:30"), hm("20:30"), 7000],
	);
	// もう帰った予約に、遅れて «来店» と «会計» が届いた
	const seat = merge(left.state, act("a", "seat"), replay("18:58"));
	assert.deepEqual([seat.state.reservations.a.status, seat.state.reservations.a.seatedMs], ["left", hm("18:58")]);
	const pay = merge(seat.state, act("a", "pay", { billAmount: 7000 }), replay("20:20"));
	assert.deepEqual(
		[pay.line, pay.state.reservations.a.status, pay.state.reservations.a.paidMs],
		["merged:already_done", "left", hm("20:20")],
	);
	assert.equal(
		merge(left.state, act("a", "pay", { billAmount: 9000 }), replay("20:20")).line,
		"conflict:field_conflict",
	);
});

test("取消と «来なかった»・確定と取消・消すと来店", () => {
	const missed = run(base, act("a", "no_show"), online("19:30")).state;
	assert.equal(merge(missed, act("a", "cancel"), media({ nowMs: hm("19:40") })).line, "conflict:cancel_after_no_show");
	const cancelled = run(base, act("a", "cancel"), online("18:00")).state;
	assert.equal(merge(cancelled, act("a", "cancel"), media()).line, "merged:already_done");
	assert.equal(merge(cancelled, act("a", "no_show"), replay("19:30")).line, "merged:already_done");
	assert.equal(merge(cancelled, act("a", "confirm"), replay("17:00")).line, "conflict:confirm_after_cancel");
	assert.equal(merge(base, act("a", "decline"), replay("12:30")).line, "conflict:decline_after_confirm");
	const seated = run(base, act("a", "seat"), online("19:00")).state;
	const removed = merge(seated, act("a", "delete"), replay("18:50"));
	assert.deepEqual([removed.line, removed.state.reservations.a.status], ["conflict:delete_after_arrival", "seated"]);
	const deleted = run(base, act("a", "delete")).state;
	assert.equal(merge(deleted, act("a", "seat"), replay("19:00")).line, "conflict:arrived_after_delete");
	assert.equal(merge(seated, act("a", "undo_seat"), replay("19:10")).state.reservations.a.status, "confirmed");
});

test("つながっていて版も新しいときの押し間違いは、合わせずに断る", () => {
	const cancelled = run(base, act("a", "cancel")).state;
	assert.equal(merge(cancelled, act("a", "seat"), online("19:00")).line, "rejected:invalid_transition");
	const fresh = act("a", "seat", { base: { lockNo: cancelled.reservations.a.lockNo } });
	assert.equal(merge(cancelled, fresh, online("19:00")).line, "rejected:invalid_transition");
	const old = act("a", "seat", { base: { lockNo: 0 } });
	assert.equal(merge(cancelled, old, online("19:00")).line, "conflict:arrived_after_cancel");
});

test("2 台が同じ卓に別の予約を入れた: 先に届いたほうが卓を持ち、もう片方は別の卓へ", () => {
	const mine = phone("p", "19:30", 2, { tableIds: ["T1"] });
	const moved = merge(base, mine, replay("12:30"));
	assert.deepEqual(
		[moved.line, tablesOf(moved.state, "p"), tablesOf(moved.state, "a")],
		["merged:table_moved", ["T2"], ["T1"]],
	);
	assert.equal(merge(moved.state, mine, replay("12:30")).line, "merged:already_done");
});

test("戻ったら満席だった電話の予約: 消さずに未配置で残し、縮めれば入る長さを添える", () => {
	const one = play(
		store({
			tables: [table("T1", 1, 2)],
			durationRules: [{ minParty: 1, maxParty: 4, servicePeriodId: null, durationMinutes: 120, shortMinutes: 60 }],
		}),
		phone("a", "19:00", 2, { tableIds: ["T1"] }),
	);
	const result = merge(one, phone("p", "18:00", 2), replay("12:30"));
	assert.deepEqual([result.line, result.state.reservations.p.isUnassigned], ["conflict:unassigned", true]);
	const asked = Object.values(result.state.inbox).find((item) => item.kind === "overlap");
	assert.deepEqual(asked?.payload.shortStay, { durationMinutes: 60, endMs: hm("19:00") });
	// サイトから先に入っていた予約とぶつかっても、どちらも残る
	const site = play(store({ tables: [table("T1", 1, 2)] }), [
		phone("m", "19:00", 2, { source: "site_controller", externalId: "e1" }),
		media(),
	]);
	const both = merge(site, phone("p", "19:00", 2, { tableIds: ["T1"] }), replay("12:30"));
	assert.deepEqual([tablesOf(both.state, "m"), both.state.reservations.p.status], [["T1"], "confirmed"]);
});

test("飛び込みを座らせた卓にネット予約が入っていた: 飛び込みはそのまま、予約のほうを動かす", () => {
	const walkIn: LedgerCommand = { type: "walk_in.seat", id: "w", code: "W", partySize: 2, tableIds: ["T1"] };
	const moved = merge(base, walkIn, replay("18:30"));
	assert.deepEqual([tablesOf(moved.state, "w"), tablesOf(moved.state, "a")], [["T1"], ["T2"]]);
	const one = play(store({ tables: [table("T1", 1, 2)] }), phone("a", "19:00"));
	const doubled = merge(one, walkIn, replay("18:30"));
	assert.deepEqual([doubled.line, doubled.state.seats.w[0].allowOverlap], ["conflict:overlapped", true]);
});

test("卓が重なったとき、着席済みと固定は動かさない", () => {
	const locked = play(
		store({ tables: [table("T1", 1, 2), table("T2", 1, 2)] }),
		phone("a", "19:00", 2, { tableIds: ["T1"] }),
	);
	const walkIn: LedgerCommand = { type: "walk_in.seat", id: "w", code: "W", partySize: 2, tableIds: ["T1"] };
	const result = merge(locked, walkIn, replay("18:30"));
	assert.deepEqual([result.line, tablesOf(result.state, "a")], ["conflict:overlapped", ["T1"]]);
});

test("席の移動: 同じ所なら何もしない・後の移動を採る・取られていたら今の卓のまま知らせる", () => {
	const assign = (tableIds: string[], seen: string[], extra: object = {}): LedgerCommand => ({
		type: "seating.assign",
		reservationId: "a",
		tableIds,
		base: { lockNo: 0, values: { tableIds: seen } },
		...extra,
	});
	const now = other(base, "12:10", { type: "seating.assign", reservationId: "a", tableIds: ["T3"] });
	const ctx = (time: string) => replay(time, { history: now.history });
	assert.equal(merge(now.state, assign(["T3"], ["T1"]), ctx("12:20")).line, "merged:already_done");
	const later = merge(now.state, assign(["T4"], ["T1"]), ctx("12:20"));
	assert.deepEqual([later.line, tablesOf(later.state, "a")], ["conflict:field_conflict", ["T4"]]);
	const earlier = merge(now.state, assign(["T4"], ["T1"]), ctx("12:05"));
	assert.deepEqual([earlier.line, tablesOf(earlier.state, "a")], ["conflict:field_conflict", ["T3"]]);

	const busy = play(base, phone("b", "19:00", 2, { tableIds: ["T2"] }));
	const blocked = merge(busy, assign(["T2"], ["T1"], { startMs: hm("19:30") }), replay("12:30"));
	assert.deepEqual(
		[blocked.line, tablesOf(blocked.state, "a"), blocked.state.reservations.a.startMs],
		["conflict:table_taken", ["T1"], hm("19:30")],
	);
	const gone = run(base, act("a", "cancel")).state;
	assert.equal(merge(gone, assign(["T2"], ["T1"]), replay("12:30")).line, "merged:not_needed");
});

test("自動配席だけが卓を動かしていたら、先に押した担当者の選択を採る。空いていなければ今の卓のまま知らせる (#2393)", () => {
	const assign = (tableIds: string[], extra: object = {}): LedgerCommand => ({
		type: "seating.assign",
		reservationId: "a",
		tableIds,
		base: { lockNo: 0, values: { tableIds: ["T1"] } },
		...extra,
	});
	// 4 名を T1 へ入れるために、2 名の a を自動で移す
	const auto = other(base, "12:10", {
		type: "seating.apply_plan",
		moves: [{ reservationId: "a", from: ["T1"], to: ["T3"] }],
	});
	assert.deepEqual(
		auto.history.map((event) => event.actor.kind),
		["auto_assign"],
	);
	for (const time of ["12:05", "12:20"]) {
		const ctx = replay(time, { history: auto.history });
		const free = merge(auto.state, assign(["T4"]), ctx);
		assert.deepEqual(
			[free.line, tablesOf(free.state, "a"), openInbox(free.state), free.state.reservations.a.lockKind],
			["merged:fields_merged", ["T4"], [], "table"],
			time,
		);
	}
	// 選んだ卓にほかの予約がいる。重ねて置くと決めていても、その予約は動かさず、重ねもしない
	const taken = play(auto.state, phone("b", "19:00", 2, { tableIds: ["T4"] }));
	for (const extra of [{}, { onConflict: "displace" }, { onConflict: "force" }]) {
		const result = merge(taken, assign(["T4"], extra), replay("12:05", { history: auto.history }));
		assert.deepEqual(
			[result.line, tablesOf(result.state, "a"), tablesOf(result.state, "b")],
			["conflict:field_conflict", ["T3"], ["T4"]],
		);
	}
	// 自動配席の後に、ほかの担当者も動かしていたら、これまでどおり後の操作を採る
	const person = other(auto.state, "12:15", { type: "seating.assign", reservationId: "a", tableIds: ["T2"] });
	const both = [...auto.history, ...person.history];
	const late = merge(person.state, assign(["T4"]), replay("12:05", { history: both }));
	assert.deepEqual([late.line, tablesOf(late.state, "a")], ["conflict:field_conflict", ["T2"]]);
});

test("取り消された予約の日時の変更は当てず、メモだけを残して人に渡す", () => {
	const cancelled = run(base, act("a", "cancel"), guest()).state;
	const result = merge(
		cancelled,
		update("a", { startMs: hm("20:00"), staffNote: "電話あり" }, { startMs: hm("19:00"), staffNote: "窓側" }),
		replay("12:30"),
	);
	const r = result.state.reservations.a;
	assert.deepEqual(
		[result.line, r.status, r.startMs, r.staffNote],
		["conflict:changed_after_end", "cancelled", hm("19:00"), "電話あり"],
	);
});

test("サイトからの変更が、店の人の変更とぶつかった", () => {
	const site = run(store(), phone("m", "19:00", 2, { source: "site_controller", externalId: "e1" }), media()).state;
	const now = other(site, "12:10", { type: "reservation.update", id: "m", changes: { staffNote: "窓側" } });
	const result = merge(
		now.state,
		{ type: "reservation.update", id: "m", changes: { partySize: 4, startMs: hm("19:30") } },
		media({ nowMs: hm("12:20") }),
	);
	assert.deepEqual(
		[result.outcome, result.state.reservations.m.partySize, tablesOf(result.state, "m")],
		["applied", 4, ["T3"]],
	);
});

test("別の端末がもう済ませた操作は、送れなかったことにしない", () => {
	const block: LedgerCommand = {
		type: "block.add",
		blocks: [{ id: "x", tableId: "T1", startMs: hm("13:00"), endMs: hm("14:00") }],
	};
	const blocked = play(base, block);
	assert.equal(merge(blocked, block, replay("12:30")).line, "merged:already_done");
	const opened = play(blocked, { type: "block.remove", ids: ["x"] });
	assert.equal(merge(opened, { type: "block.remove", ids: ["x"] }, replay("12:30")).line, "merged:already_done");
	const seated = run(base, act("a", "seat"), online("19:00")).state;
	assert.equal(
		merge(seated, { type: "reservation.mark", id: "a", mark: "arrived", isOn: true }, replay("18:58")).line,
		"merged:already_done",
	);
	assert.equal(merge(base, act("none", "seat"), replay("18:58")).line, "rejected:not_found");
});

test("続きの操作を 1 回で当てる: 両方が残る。後ろが断られたら、前も残らない", () => {
	const held = play(store(), phone("h", "19:00", 2, { hold: true }));
	const contact: LedgerCommand = { type: "reservation.update", id: "h", changes: { guestName: "佐藤" } };
	const ctx = guest({ nowMs: held.reservations.h.createdMs + 1000 });
	const both = reconcileAll(held, [contact, act("h", "confirm")], ctx);
	assert.ok(both.decision.ok);
	const { patch, events, state } = both.decision;
	assert.deepEqual([both.outcome, both.code], ["applied", "ok"]);
	assert.deepEqual(
		events.filter((event) => event.entity === "reservation").map((event) => event.kind),
		["changed", "confirmed"],
	);
	assert.deepEqual([state.reservations.h.status, state.reservations.h.guestName], ["confirmed", "佐藤"]);
	assert.deepEqual(applyPatch(held, patch), state);
	assertConsistent(state);
	const refused = reconcileAll(held, [contact, { ...contact, id: "none" }], ctx);
	assert.deepEqual([refused.outcome, refused.code, refused.decision.ok], ["rejected", "not_found", false]);
});

// #2405
test("統合でキャンセルした予約への担当者の変更は保存せず、最後に残った予約を案内する", () => {
	const cancelInto = (id: string, kept: string) =>
		act(id, "cancel", { cancelledBy: "system", cancelReason: mergedReason({ id: kept, code: kept.toUpperCase() }) });
	const state = play(
		store(),
		phone("a", "18:00"),
		phone("b", "18:00"),
		phone("c", "18:00"),
		cancelInto("a", "b"),
		cancelInto("b", "c"),
	);
	const refused: LedgerCommand[] = [
		update("a", { allergies: ["そば"] }, { allergies: [] }),
		{ type: "reservation.update", id: "a", changes: { partySize: 3 } },
		{ type: "seating.assign", reservationId: "a", tableIds: ["t1"], base: { lockNo: 0 } },
		act("a", "cancel", { cancelledBy: "guest", base: { lockNo: 0 } }),
		act("a", "no_show"),
	];
	for (const command of refused) {
		for (const ctx of [online("18:00"), replay("17:00")]) {
			const { decision } = merge(state, command, ctx);
			assert.ok(!decision.ok);
			assert.deepEqual(
				[decision.reason.code, decision.reason.details],
				["merged_away", { reservationIds: ["c"], code: "C" }],
			);
		}
	}
	// 来店は受け、復元と、自動の処理（顧客の結び付けなど）も受ける
	assert.equal(
		merge(state, act("a", "seat", { base: { lockNo: 0 } }), online("18:00")).state.reservations.a.status,
		"seated",
	);
	assert.equal(merge(state, act("a", "restore"), online("18:00")).state.reservations.a.status, "confirmed");
	const system = online("18:00", { actor: { kind: "system", id: null, name: "guest_link" } });
	assert.equal(
		merge(state, { type: "reservation.update", id: "a", changes: { guestId: "g" } }, system).outcome,
		"applied",
	);
});

// #2405 統合・復元・逆向きの統合の後に復元を元に戻すと、2 件が互いを残した予約として指す
test("2 件が互いを残した予約として指しても止まらず、相手の予約を案内する", () => {
	const into = (id: string, kept: string) =>
		act(id, "cancel", { cancelledBy: "system", cancelReason: mergedReason({ id: kept, code: kept.toUpperCase() }) });
	const state = play(
		store(),
		...["a", "b", "c"].map((id) => phone(id, "18:00")),
		into("a", "b"),
		into("b", "a"),
		into("c", "a"),
	);
	const keptFrom = (id: string) => {
		const { decision } = merge(state, act(id, "no_show"), online("18:00"));
		assert.ok(!decision.ok);
		assert.equal(decision.reason.code, "merged_away");
		return (decision.reason.details as { code: string }).code;
	};
	assert.deepEqual(["a", "b", "c"].map(keptFrom), ["B", "A", "B"]);
});
