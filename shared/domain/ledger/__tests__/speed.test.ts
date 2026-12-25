import test from "node:test";
import assert from "node:assert/strict";
import type { LedgerCommand } from "../commands";
import { decide } from "../decide";
import { slotsOf } from "../select";
import type { LedgerState } from "../types";
import { hm, phone, play, staff, store, system, table } from "./fixture";

/**
 * 1 卓に 3 組の夜。17 時から 24 時まで 3 回転し、19 時台は空きがほとんど無い（組み直しの探索が毎回走る）。
 * counterSeats を指定すると、その席数のカウンター（席数で数える席）も、同じ混み具合まで埋める
 */
function bigStore(count = 100, counterSeats = 0): LedgerState {
	const tables = Array.from({ length: count }, (_, i) =>
		table(`T${String(i).padStart(3, "0")}`, 1, [2, 4, 4, 6][i % 4]),
	);
	const counter = table("C", 1, counterSeats, { seatTypeId: "bar", isShared: true, shape: "counter", priority: 900 });
	let state = store({ tables: counterSeats > 0 ? [...tables, counter] : tables, state: { groups: [] } });
	for (let i = 0; i < count * 3 + Math.ceil(counterSeats * 1.5); i++) {
		const hour = [17, 17.25, 19, 19.25, 19.5, 21.25, 21.5, 21.75, 17, 21.5, 19.25, 17.25][i % 12];
		const time = `${Math.floor(hour)}:${String((hour % 1) * 60).padStart(2, "0")}`;
		const result = decide(
			state,
			phone(`r${i}`, time, [2, 2, 3, 4, 2, 5][i % 6], { lockTable: false }),
			system({ nowMs: hm("09:00") }),
		);
		if (result.ok) state = result.state;
	}
	return state;
}

test("100 卓・300 予約の 1 日でも、1 回の判定が遅くならない", () => {
	const state = bigStore();
	const count = Object.keys(state.reservations).length;
	const busy = Object.values(state.seats).filter(([seat]) => seat.startMs <= hm("20:00") && hm("20:00") < seat.endMs);
	assert.ok(count >= 280, `予約 ${count}`);
	const free = Object.keys(state.tables)[99];
	const commands: [string, (i: number) => LedgerCommand][] = [
		["電話の予約", (i) => phone(`n${i}`, "19:00", 4)],
		["満席で断る", (i) => phone(`n${i}`, "19:00", 6)],
		[
			"日時の変更",
			(i) => ({ type: "reservation.update", id: `r${i}`, changes: { startMs: hm("18:30"), partySize: 4 } }),
		],
		["メモ", (i) => ({ type: "reservation.update", id: `r${i}`, changes: { staffNote: `${i}` } })],
		["来店", (i) => ({ type: "reservation.action", id: `r${i}`, action: "seat" })],
		["席の移動", (i) => ({ type: "seating.assign", reservationId: `r${i}`, tableIds: [free], onConflict: "displace" })],
		["取消", (i) => ({ type: "reservation.action", id: `r${i}`, action: "cancel" })],
	];
	const lines: string[] = [];
	for (const [name, commandOf] of commands) {
		const times: number[] = [];
		for (let i = 0; i < 60; i++) {
			const start = performance.now();
			decide(state, commandOf(i), staff({ nowMs: hm("12:00") }));
			times.push(performance.now() - start);
		}
		times.sort((a, b) => a - b);
		lines.push(
			`${name}: 中央 ${times[30].toFixed(1)}ms / 95% ${times[57].toFixed(1)}ms / 最大 ${times[59].toFixed(1)}ms`,
		);
		// 目標は 20ms。混んだ CI でも落ちないように、桁が変わったときだけ落とす
		assert.ok(times[30] < 60, lines[lines.length - 1]);
	}
	if (process.env.SHOW_SPEED) console.log([`予約 ${count}・20 時に使用中 ${busy.length} 卓`, ...lines].join("\n"));
});

test("60 卓・100 卓・カウンター 60〜120 席の混んだ日でも、1 日ぶんの空席の一覧が遅くならない", () => {
	const lines: string[] = [];
	for (const [count, counterSeats, isFrozen] of [
		[60, 0, false],
		[100, 0, false],
		// 席割りの確定後は、満席の時刻ごとに、席の移動の案も探す（#2302）
		[60, 0, true],
		[100, 0, true],
		// 席数の多いカウンターには、同じ時間に数十組が座る。どの組に退いてもらうかの組み合わせが最も多い
		[24, 60, false],
		[24, 60, true],
		[30, 80, false],
		[30, 80, true],
		[40, 120, false],
		[40, 120, true],
	] as const) {
		const open = bigStore(count, counterSeats);
		const seats = `${count} 卓${counterSeats > 0 ? `・カウンター ${counterSeats} 席` : ""}`;
		const state = isFrozen ? play(open, [{ type: "day.freeze" }, system({ nowMs: hm("12:00") })]) : open;
		const asker = isFrozen ? ({ channel: "staff", proposesMoves: true } as const) : ({ channel: "web" } as const);
		const times: number[] = [];
		const runs = counterSeats > 0 ? 10 : 40;
		for (let i = 0; i < runs; i++) {
			const start = performance.now();
			const { slots } = slotsOf(state, { nowMs: hm("12:00"), ...asker, partySize: 2 + (i % 5) });
			times.push(performance.now() - start);
			assert.ok(slots.length > 0);
		}
		times.sort((a, b) => a - b);
		lines.push(
			`${seats}・予約 ${Object.keys(state.reservations).length}${isFrozen ? "・確定後" : ""}: 中央 ${times[runs / 2].toFixed(1)}ms / 最大 ${times[runs - 1].toFixed(1)}ms`,
		);
		assert.ok(times[runs / 2] < (counterSeats > 0 ? 500 : 200), lines[lines.length - 1]);
	}
	if (process.env.SHOW_SPEED) console.log(lines.join("\n"));
});
