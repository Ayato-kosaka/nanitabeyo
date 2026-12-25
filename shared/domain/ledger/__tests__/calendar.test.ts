import test from "node:test";
import assert from "node:assert/strict";
import { calendarDayOf, fewestFreeOf } from "../calendar";
import { act, hm, phone, play, store, table } from "./fixture";

const tables = [table("T1", 1, 2), table("T2", 1, 4), { ...table("C", 1, 4), isShared: true }];

test("組数と人数を時間帯ごとに数え、いちばん混む時刻に空いている卓の数を出す", () => {
	const state = play(
		store({ tables }),
		phone("a", "19:00", 2, { tableIds: ["T1"] }),
		phone("b", "19:30", 4, { tableIds: ["T2"] }),
		phone("c", "19:30", 2, { tableIds: ["C"] }),
		phone("d", "19:00", 1),
		act("d", "cancel"),
	);
	const day = calendarDayOf(state);
	assert.deepEqual([day.groups, day.covers, day.unassigned, day.tables], [3, 8, 0, 3]);
	const dinner = day.periods.at(-1)!;
	// 相席のカウンターは 4 席のうち 2 席を使用中。空いている卓には数えず、残りの席の数を別に出す
	assert.deepEqual([dinner.groups, dinner.covers, dinner.freeTables, dinner.freeSeats], [3, 8, 0, 2]);
	const full = play(state, phone("e", "19:30", 2, { tableIds: ["C"] }));
	const { freeTables, freeSeats } = calendarDayOf(full).periods.at(-1)!;
	assert.deepEqual([freeTables, freeSeats], [0, 0]);
});

test("ウォークインは、予約の組数と人数に含めず、分けて数える", () => {
	const walkIn = { type: "walk_in.seat", id: "w", code: "w", partySize: 3, tableIds: ["T2"] } as const;
	const state = play(store({ tables }), phone("a", "19:00", 2, { tableIds: ["T1"] }), walkIn);
	const day = calendarDayOf(state);
	assert.deepEqual([day.groups, day.covers, day.walkIns], [1, 2, { groups: 1, covers: 3 }]);
});

test("使えない時間は埋まった卓に数え、休みの日は時間帯を出さない", () => {
	const blocked = play(store({ tables }), {
		type: "block.add",
		blocks: [{ id: "x", tableId: "T1", startMs: hm("18:00"), endMs: hm("20:00") }],
	});
	assert.equal(calendarDayOf(blocked).periods.at(-1)!.freeTables, 2);
	const closed = { ...blocked, overrides: [{ kind: "closed" as const, startMinute: null, endMinute: null }] };
	assert.deepEqual(calendarDayOf(closed).periods, []);
});

test("時間帯の途中で空く卓は、最も少ない時刻の数で数える", () => {
	const state = play(
		store({ tables }),
		phone("a", "17:00", 2, { tableIds: ["T1"] }),
		phone("b", "18:30", 4, { tableIds: ["T2"] }),
	);
	const fewestFree = fewestFreeOf(state);
	assert.deepEqual(fewestFree(hm("17:00"), hm("18:00")), { freeTables: 2, freeSeats: 0 });
	// 18:30 から 19:00 までは、a と b が同時に卓を使う
	assert.equal(fewestFree(hm("18:00"), hm("19:00")).freeTables, 1);
	assert.equal(fewestFree(hm("21:00"), hm("22:00")).freeTables, 3);
});

test("退店予定を過ぎて着席中の組の卓は、その時刻まで空いている卓に数えない", () => {
	const state = play(store({ tables }), phone("a", "17:00", 2, { tableIds: ["T1"] }), act("a", "seat"));
	const nowMs = hm("22:30");
	assert.equal(fewestFreeOf(state)(nowMs, hm("23:00")).freeTables, 3);
	assert.equal(fewestFreeOf(state, nowMs)(nowMs, hm("23:00")).freeTables, 2);
});
