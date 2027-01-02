import test from "node:test";
import assert from "node:assert/strict";
import { dueCommands, judgedKey, nextDueMs, openingMs } from "../clock";
import type { LedgerCommand } from "../commands";
import { proposeSeating } from "../propose";
import type { LedgerState } from "../types";
import {
	act,
	guest,
	hm,
	media,
	openInbox,
	phone,
	play,
	run,
	staff,
	store,
	system,
	table,
	tablesOf,
	web,
} from "./fixture";

/** その時刻にすることを全部当てる。当てたあとに、もう一度同じものが出てこないことも確かめる */
function tick(state: LedgerState, time: string): { state: LedgerState; types: string[] } {
	const nowMs = hm(time);
	const types: string[] = [];
	for (const { command, dueMs } of dueCommands(state, nowMs)) {
		state = run(state, command, system({ nowMs, occurredMs: dueMs })).state;
		types.push(command.type + ("action" in command ? `:${command.action}` : ""));
	}
	assert.deepEqual(dueCommands(state, nowMs), [], `${time} にもう一度出てきた`);
	return { state, types };
}
/** 締めは別に確かめるので、ここでは先に締めておく */
const frozen = (options?: Parameters<typeof store>[0]) => play(store(options), { type: "day.freeze" });

test("仮押さえと承認待ちは、期限が来たら席を空ける", () => {
	const held = play(frozen(), [web("a", "19:00", 2, { hold: true }), guest()]);
	assert.equal(nextDueMs(held, hm("12:00")), hm("12:10"));
	assert.deepEqual(tick(held, "12:09").types, []);
	const expired = tick(held, "12:11");
	assert.deepEqual(
		[expired.types, expired.state.reservations.a.cancelReason],
		[["reservation.action:cancel"], "hold_expired"],
	);

	const asked = play(frozen({ settings: { webConfirmMode: "request", requestExpireHours: 1 } }), [
		web("a", "19:00"),
		guest(),
	]);
	const r = tick(asked, "13:00").state.reservations.a;
	assert.deepEqual([r.status, r.cancelledBy, r.cancelReason], ["cancelled", "system", "request_expired"]);
});

test("帰る予定を過ぎた組の帯を延ばし、後ろの予約は動かす。動かせなければ受信箱で知らせる", () => {
	const base = play(
		frozen({ tables: [table("T1", 1, 2), table("T2", 1, 2)] }),
		phone("a", "17:00", 2, { tableIds: ["T1"] }),
		phone("b", "19:00", 2, { tableIds: ["T1"], lockTable: false }),
		[act("a", "seat"), staff({ nowMs: hm("17:00") })],
	);
	assert.equal(nextDueMs(base, hm("18:00")), hm("19:00"));
	const late = tick(base, "19:00").state;
	assert.deepEqual([late.reservations.a.endMs, tablesOf(late, "b")], [hm("19:15"), ["T2"]]);
	const busy = play(base, phone("c", "19:00", 2, { tableIds: ["T2"] }));
	const stuck = tick(busy, "19:20").state;
	assert.deepEqual([stuck.reservations.a.endMs, openInbox(stuck)], [hm("19:30"), ["overlap:overlapped"]]);
});

test("会計から決めた分数で退店にする（店が決めたときだけ）", () => {
	const paid = (minutes: number | null) =>
		play(
			frozen({ settings: { autoLeaveMinutesAfterPaid: minutes } }),
			phone("a", "17:00"),
			[act("a", "seat"), staff({ nowMs: hm("17:00") })],
			[act("a", "pay"), staff({ nowMs: hm("18:00") })],
		);
	const left = tick(paid(10), "18:12").state.reservations.a;
	assert.deepEqual([left.status, left.leftMs], ["left", hm("18:10")]);
	assert.deepEqual(tick(paid(null), "18:12").types, []);
});

test("自動の締めは最初の入店の前。人が確かめる店では «確認待ち» にして知らせる", () => {
	const base = play(store({ settings: { freezeMode: "auto", freezeMinutesBeforeOpen: 60 } }), phone("a", "19:00"));
	const opening = openingMs(base)!;
	assert.ok(nextDueMs(base, hm("06:00"))! <= opening);
	const auto = run(base, dueCommands(base, opening)[0].command, system({ nowMs: opening })).state;
	assert.equal(auto.day?.state, "frozen");
	const manual = store({ settings: { freezeMode: "manual_confirm" } });
	const waiting = run(manual, dueCommands(manual, opening)[0].command, system({ nowMs: opening })).state;
	assert.deepEqual([waiting.day?.state, openInbox(waiting)[0]?.split(":")[0]], ["awaiting_confirm", "freeze_confirm"]);
	assert.equal(
		openingMs(store({ state: { overrides: [{ kind: "closed", startMinute: null, endMinute: null }] } })),
		null,
	);
});

test("自動で確定する店舗でも、卓が未定の予約が残る日は確定せず、確認を通知する", () => {
	const settings = { freezeMode: "auto", freezeMinutesBeforeOpen: 60 } as const;
	const loose = play(store({ settings }), phone("a", "19:00"), { type: "seating.unassign", reservationId: "a" });
	const nowMs = openingMs(loose)! - 60 * 60_000;
	assert.equal(loose.reservations.a?.isUnassigned, true);
	const waiting = run(loose, dueCommands(loose, nowMs)[0].command, system({ nowMs })).state;
	assert.deepEqual(
		[waiting.day?.state, openInbox(waiting).at(-1)?.split(":")[0]],
		["awaiting_confirm", "freeze_confirm"],
	);
	// 通知は 1 回だけ。同じ日に何度も送らない
	assert.deepEqual(dueCommands(waiting, nowMs + 60_000), []);
});

test("締めの時刻を過ぎてから人が解除した日は、自動でまた締めない。先に解除した日は時刻どおり締める", () => {
	const base = store({ settings: { freezeMode: "auto", freezeMinutesBeforeOpen: 60 } });
	const dueMs = openingMs(base)! - 60 * 60_000;
	const toggle = (nowMs: number) => {
		const frozen = run(base, { type: "day.freeze" }, staff({ nowMs })).state;
		return run(frozen, { type: "day.unfreeze" }, staff({ nowMs })).state;
	};
	const typesAt = (state: LedgerState) => dueCommands(state, dueMs + 60_000).map(({ command }) => command.type);
	assert.deepEqual(typesAt(base), ["day.freeze"]);
	assert.deepEqual(typesAt(toggle(dueMs - 60_000)), ["day.freeze"]);
	assert.deepEqual(typesAt(toggle(dueMs + 30_000)), []);
});

test("同じ版を見て決めた同じ操作は同じ鍵、版か操作が違えば別の鍵になる", () => {
	const state = play(store(), phone("a", "19:00"), act("a", "seat"));
	const extend = (time: string) =>
		dueCommands(state, hm(time)).find(({ command }) => command.type === "reservation.extend")!.command;
	const command = extend("23:30");
	assert.deepEqual(judgedKey(state, command), judgedKey(state, extend("23:30")));
	const extended = run(state, command, system({ nowMs: hm("23:30") })).state;
	assert.notDeepEqual(judgedKey(extended, command), judgedKey(state, command));
	assert.notDeepEqual(judgedKey(state, extend("23:50")), judgedKey(state, command));
});

test("呼んだ人が来なかった順番は、期限で流す", () => {
	const add: LedgerCommand = {
		type: "waitlist.add",
		entry: { id: "w", kind: "walk_in", partySize: 2, guestName: "待つ人" },
	};
	const called = play(frozen(), add, { type: "waitlist.notify", id: "w" });
	const later = tick(called, "12:16");
	assert.deepEqual([later.types, later.state.waitlist.w.status], [["waitlist.close"], "expired"]);
});

test("配席の案: 未配置を空きに入れ、要るときだけほかを動かす。固定と着席中は動かさない", () => {
	const tables = [table("T1", 1, 2), table("T2", 1, 2), table("T4", 1, 4)];
	const base = play(
		store({ tables }),
		phone("a", "19:00", 2, { tableIds: ["T4"], lockTable: false }),
		phone("b", "19:00", 2, { tableIds: ["T1"] }),
	);
	const taken = play(base, [
		phone("m", "19:00", 4, { source: "site_controller", externalId: "e", tableIds: null }),
		media(),
	]);
	const loose = play(taken, { type: "seating.unassign", reservationId: "m" });
	const { command, unplaced } = proposeSeating(loose, hm("12:00"));
	assert.deepEqual(unplaced, []);
	const { state } = run(loose, command!);
	assert.deepEqual([tablesOf(state, "m"), tablesOf(state, "a"), tablesOf(state, "b")], [["T4"], ["T2"], ["T1"]]);
	assert.equal(proposeSeating(state, hm("12:00")).command, null);

	const locked = play(store({ tables }), phone("a", "19:00", 2, { tableIds: ["T4"] }), [
		phone("m", "19:00", 4, { source: "site_controller", externalId: "e" }),
		media(),
	]);
	assert.deepEqual(proposeSeating(locked, hm("12:00")), {
		command: null,
		unplaced: [{ reservationId: "m", reason: "full" }],
	});
	const big = play(store({ tables }), [
		phone("g", "19:00", 9, { source: "site_controller", externalId: "g" }),
		media(),
	]);
	assert.equal(proposeSeating(big, hm("12:00")).unplaced[0].reason, "no_table_for_party");
});
