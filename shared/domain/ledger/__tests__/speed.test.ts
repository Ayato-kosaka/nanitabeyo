import test from "node:test";
import assert from "node:assert/strict";
import type { LedgerCommand } from "../commands";
import { decide } from "../decide";
import { slotsOf } from "../select";
import type { LedgerState } from "../types";
import { hm, phone, play, staff, store, system, table } from "./fixture";

/**
 * 1 卓に 3 組の夜。17 時から 24 時まで 3 回転し、19 時台は空きがほとんど無い（組み直しの探索が毎回走る）。
 * counterSeats を指定すると、その席数のカウンター（席数で数える席）も、同じ混み具合まで埋める。
 * isJoined なら、隣り合う 4 名卓 2 卓ずつを連結できる
 */
function bigStore(count = 100, counterSeats = 0, isJoined = false): LedgerState {
	const tables = Array.from({ length: count }, (_, i) =>
		table(`T${String(i).padStart(3, "0")}`, 1, [2, 4, 4, 6][i % 4]),
	);
	const counter = table("C", 1, counterSeats, { seatTypeId: "bar", isShared: true, shape: "counter", priority: 900 });
	const groups = Array.from({ length: isJoined ? Math.floor(count / 4) : 0 }, (_, i) => {
		const tableIds = [tables[i * 4 + 1].id, tables[i * 4 + 2].id];
		return { id: `G${i}`, name: tableIds.join("+"), tableIds, minParty: 5, maxParty: 8, priority: 200 };
	});
	let state = store({ tables: counterSeats > 0 ? [...tables, counter] : tables, state: { groups } });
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

/** この試験が使った CPU の時間。ほかの試験を並行して実行しても、待ち時間を含まない */
const cpuMs = () => {
	const { user, system } = process.cpuUsage();
	return (user + system) / 1000;
};

/**
 * #2298 応答時間の対象は、200 卓とカウンター 30 席まで。300 卓は seating.test.ts で、探索の上限に達しないことだけを確かめる
 */
test("60〜200 卓・カウンター 30〜120 席の混んだ日でも、1 日ぶんの空席の一覧と登録の判定が遅くならない", () => {
	const lines: string[] = [];
	const stores = new Map<string, LedgerState>();
	for (const [count, counterSeats, isFrozen, isJoined] of [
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
		// 連結のある大型店。2 組を続けて移す組み合わせが最も多い
		[100, 0, false, true],
		[150, 0, false, true],
		[200, 30, false, true],
		[200, 30, true, true],
	] as [number, number, boolean, boolean?][]) {
		const seats = `${count} 卓${counterSeats > 0 ? `・カウンター ${counterSeats} 席` : ""}${isJoined ? "・連結あり" : ""}`;
		const open = stores.get(seats) ?? bigStore(count, counterSeats, isJoined);
		stores.set(seats, open);
		const state = isFrozen ? play(open, [{ type: "day.freeze" }, system({ nowMs: hm("12:00") })]) : open;
		const asker = isFrozen ? ({ channel: "staff", proposesMoves: true } as const) : ({ channel: "web" } as const);
		const times: number[] = [];
		const runs = counterSeats > 0 || isJoined ? 10 : 40;
		const listStart = cpuMs();
		for (let i = 0; i < runs; i++) {
			const start = performance.now();
			const { slots } = slotsOf(state, { nowMs: hm("12:00"), ...asker, partySize: 2 + (i % 5) });
			times.push(performance.now() - start);
			assert.ok(slots.length > 0);
		}
		const listCpu = (cpuMs() - listStart) / runs;
		times.sort((a, b) => a - b);
		// 登録の判定。店舗の台帳を押さえている間に計算するので、1 件の最大も見る
		const ones: number[] = [];
		const oneStart = cpuMs();
		for (let i = 0; i < 40; i++) {
			const time = `${17 + (i % 5)}:${i % 2 ? "30" : "00"}`;
			const start = performance.now();
			decide(state, phone(`n${i}`, time, 2 + (i % 5)), staff({ nowMs: hm("12:00") }));
			ones.push(performance.now() - start);
		}
		const oneCpu = (cpuMs() - oneStart) / ones.length;
		ones.sort((a, b) => a - b);
		lines.push(
			`${seats}・予約 ${Object.keys(state.reservations).length}${isFrozen ? "・確定後" : ""}: 一覧 中央 ${times[runs / 2].toFixed(1)}ms / 最大 ${times[runs - 1].toFixed(1)}ms・登録 中央 ${ones[20].toFixed(1)}ms / 最大 ${ones[39].toFixed(1)}ms`,
		);
		// 混んだ CI でも落ちないように、経過時間ではなく計算に使った時間で、桁が変わったときだけ落とす
		const used = `${lines[lines.length - 1]}（計算に使った時間 一覧 ${listCpu.toFixed(0)}ms・登録 ${oneCpu.toFixed(0)}ms）`;
		assert.ok(oneCpu < 150, used);
		assert.ok(listCpu < (counterSeats > 0 || isJoined ? 1_000 : 200), used);
	}
	if (process.env.SHOW_SPEED) console.log(lines.join("\n"));
});
