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
	// 相席のカウンターは 4 席のうち 2 席だけなので、まだ空いている
	assert.deepEqual([dinner.groups, dinner.covers, dinner.freeTables], [3, 8, 1]);
	const full = play(state, phone("e", "19:30", 2, { tableIds: ["C"] }));
	assert.equal(calendarDayOf(full).periods.at(-1)!.freeTables, 0);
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
	assert.equal(fewestFree(hm("17:00"), hm("18:00")), 2);
	// 18:30 から 19:00 までは、a と b が同時に卓を使う
	assert.equal(fewestFree(hm("18:00"), hm("19:00")), 1);
	assert.equal(fewestFree(hm("21:00"), hm("22:00")), 3);
});
