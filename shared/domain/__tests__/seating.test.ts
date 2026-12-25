import test from "node:test";
import assert from "node:assert/strict";
import { SeatingPlan, type SeatingBooking, type SeatingTable, type SeatingTableGroup } from "../seating";
import { mockDay, mockStore, randomOf, receive } from "./seatingMock";

const HOUR = 3_600_000;
const table = (id: string, maxParty: number, extra: Partial<SeatingTable> = {}): SeatingTable => ({
	id,
	seatTypeId: "table",
	minParty: 1,
	maxParty,
	priority: 100,
	isShared: false,
	...extra,
});
const booking = (
	id: string,
	partySize: number,
	from: number,
	to: number,
	tableIds: string[],
	extra: Partial<SeatingBooking> = {},
): SeatingBooking => ({
	id,
	partySize,
	startMs: from * HOUR,
	endMs: to * HOUR,
	tableIds,
	seatTypeId: null,
	isFixed: false,
	...extra,
});
const ask = (partySize: number, from: number, to: number, seatTypeId: string | null = null) => ({
	partySize,
	startMs: from * HOUR,
	endMs: to * HOUR,
	seatTypeId,
});

test("無駄の少ない卓から使う", () => {
	const plan = new SeatingPlan({ tables: [table("big", 6), table("small", 2)], bookings: [] });
	assert.deepEqual(plan.tryPlace(ask(2, 18, 20)), { ok: true, tableIds: ["small"], moves: [] });
});

test("4 名卓が 2 名で埋まっていても、2 名を動かして 4 名を受ける", () => {
	const plan = new SeatingPlan({
		tables: [table("T1", 2), table("T2", 4)],
		bookings: [booking("a", 2, 18, 20, ["T2"])],
	});
	assert.deepEqual(plan.tryPlace(ask(4, 18, 20)), {
		ok: true,
		tableIds: ["T2"],
		moves: [{ bookingId: "a", from: ["T2"], to: ["T1"] }],
	});
	// 判定だけでは何も動かない
	assert.deepEqual(plan.assignmentOf("a"), ["T2"]);
});

test("固定した予約は動かさない", () => {
	const plan = new SeatingPlan({
		tables: [table("T1", 2), table("T2", 4)],
		bookings: [booking("a", 2, 18, 20, ["T2"], { isFixed: true })],
	});
	assert.deepEqual(plan.tryPlace(ask(4, 18, 20)), { ok: false, reason: "full" });
});

test("玉突きで 2 件動かせば入る形を見つける", () => {
	const plan = new SeatingPlan({
		tables: [table("T1", 2), table("T2", 4), table("T3", 6)],
		bookings: [booking("a", 2, 18, 20, ["T2"]), booking("b", 4, 18, 20, ["T3"])],
	});
	const result = plan.tryPlace(ask(6, 18, 20));
	assert.ok(result.ok);
	assert.deepEqual(result.tableIds, ["T3"]);
	assert.equal(result.moves.length, 2);
	plan.apply({ id: "c", ...ask(6, 18, 20), isFixed: false }, result);
	assert.deepEqual([plan.assignmentOf("a"), plan.assignmentOf("b"), plan.assignmentOf("c")], [["T1"], ["T2"], ["T3"]]);
});

test("前の組が帰る時刻ちょうどから入れる", () => {
	const plan = new SeatingPlan({ tables: [table("T1", 2)], bookings: [booking("a", 2, 18, 20, ["T1"])] });
	assert.equal(plan.tryPlace(ask(2, 20, 22)).ok, true);
	assert.equal(plan.tryPlace(ask(2, 19, 21)).ok, false);
});

test("つなげる卓は、両方空いているときだけ使える", () => {
	const groups: SeatingTableGroup[] = [{ id: "g", tableIds: ["T1", "T2"], minParty: 5, maxParty: 8, priority: 1 }];
	const tables = [table("T1", 4), table("T2", 4)];
	assert.deepEqual(new SeatingPlan({ tables, groups, bookings: [] }).tryPlace(ask(7, 18, 20)), {
		ok: true,
		tableIds: ["T1", "T2"],
		moves: [],
	});
	const busy = new SeatingPlan({ tables, groups, bookings: [booking("a", 4, 19, 21, ["T2"], { isFixed: true })] });
	assert.deepEqual(busy.tryPlace(ask(7, 18, 20)), { ok: false, reason: "full" });
});

test("カウンターは席数まで、同時に座る人数で数える", () => {
	const plan = new SeatingPlan({
		tables: [table("C", 6, { isShared: true, seatTypeId: "counter" })],
		bookings: [booking("a", 2, 18, 19, ["C"]), booking("b", 2, 19, 20, ["C"]), booking("c", 2, 18, 20, ["C"])],
	});
	// a と b は入れ替わりなので、同時に座るのは 4 人まで
	assert.equal(plan.tryPlace(ask(2, 18, 20)).ok, true);
	assert.equal(plan.tryPlace(ask(3, 18, 20)).ok, false);
});

test("余る席数・連結数・優先順が同じ卓では、前後の空き時間が短い卓を使う", () => {
	const tables = ["T1", "T2", "T3"].map((id) => table(id, 2));
	// T1 は 1 日空いている。T2 は 1 時間、T3 は 30 分だけ空けて前の予約が終わる
	const bookings = [booking("a", 2, 16, 17, ["T2"]), booking("b", 2, 16, 17.5, ["T3"])];
	const place = (extra: SeatingBooking[] = []) =>
		new SeatingPlan({ tables, bookings: [...bookings, ...extra] }).tryPlace(ask(2, 18, 20));
	assert.deepEqual(place(), { ok: true, tableIds: ["T3"], moves: [] });
	// 後ろの予約との間も見る
	assert.deepEqual(place([booking("c", 2, 20, 22, ["T1"])]), { ok: true, tableIds: ["T1"], moves: [] });
	// 空き時間まで同じなら、卓の ID の順（端末と API が必ず同じ卓を選ぶ）
	assert.deepEqual(new SeatingPlan({ tables, bookings: [] }).tryPlace(ask(2, 18, 20)), {
		ok: true,
		tableIds: ["T1"],
		moves: [],
	});
});

test("前後の空き時間より、余る席数・連結数・優先順を先に見る", () => {
	// 直前に予約が終わる 4 名卓・優先順の低い 2 名卓があっても、空いたままの 2 名卓を使う
	const tables = [table("T1", 2), table("T2", 4), table("T3", 2, { priority: 200 })];
	const bookings = [booking("a", 2, 16, 18, ["T2"]), booking("b", 2, 16, 18, ["T3"])];
	const result = new SeatingPlan({ tables, bookings }).tryPlace(ask(2, 18, 20));
	assert.deepEqual(result, { ok: true, tableIds: ["T1"], moves: [] });
});

test("カウンターが埋まっていれば、カウンターの予約をテーブル席へ移して受ける", () => {
	const tables = [table("C", 6, { isShared: true, seatTypeId: "counter" }), table("T1", 2), table("T2", 2)];
	const counter = (extra: Partial<SeatingBooking> = {}) => [
		booking("a", 2, 18, 20, ["C"], extra),
		booking("b", 3, 18, 20, ["C"], extra),
	];
	const place = (bookings: SeatingBooking[], partySize = 3) =>
		new SeatingPlan({ tables, bookings }).tryPlace(ask(partySize, 18, 20));
	// 3 名はテーブル席（2 名卓）に入らない。2 名の a がテーブル席へ移れば、カウンターに入る
	assert.deepEqual(place(counter()), {
		ok: true,
		tableIds: ["C"],
		moves: [{ bookingId: "a", from: ["C"], to: ["T1"] }],
	});
	// 移さずに入る場合は、だれも移さない
	assert.deepEqual(place(counter(), 1), { ok: true, tableIds: ["C"], moves: [] });
	// 店舗が固定した予約と、カウンターを希望した予約は移さない
	assert.deepEqual(place(counter({ isFixed: true })), { ok: false, reason: "full" });
	assert.deepEqual(place(counter({ seatTypeId: "counter" })), { ok: false, reason: "full" });
});

test("カウンターが複数ある店舗では、別のカウンターへ移しても受ける", () => {
	// どちらのカウンターも 4 席に 2 名。空席は合わせて 4 席あり、1 組が移れば 4 名が並んで座れる
	const place = (extra: Partial<SeatingBooking> = {}) =>
		new SeatingPlan({
			tables: ["C1", "C2"].map((id) => table(id, 4, { isShared: true })),
			bookings: [booking("a", 2, 18, 20, ["C1"], extra), booking("b", 2, 18, 20, ["C2"], extra)],
		}).tryPlace(ask(4, 18, 20));
	assert.deepEqual(place(), {
		ok: true,
		tableIds: ["C1"],
		moves: [{ bookingId: "a", from: ["C1"], to: ["C2"] }],
	});
	assert.deepEqual(place({ isFixed: true }), { ok: false, reason: "full" });
});

test("カウンターが複数ある店舗でも、移す予約が 2 件までのすべての組み合わせを試した答えと同じ", () => {
	const next = randomOf(11);
	const pick = <T>(items: readonly T[]): T => items[next(items.length)];
	const counts = { open: 0, toCounter: 0, toTable: 0, full: 0 };
	for (let round = 0; round < 800; round++) {
		const tables = [
			...["C1", "C2"].map((id) => table(id, 3 + next(5), { isShared: true })),
			...Array.from({ length: next(3) }, (_, i) => table(`T${i}`, pick([2, 4]))),
		];
		const seats: SeatingBooking[] = [];
		const fits = (all: readonly SeatingBooking[]) => {
			try {
				assertSeated(tables, all);
				return all.every((b) => b.partySize <= tables.find(({ id }) => id === b.tableIds[0])!.maxParty);
			} catch {
				return false;
			}
		};
		for (let i = 0; i < 9; i++) {
			const from = 17 + next(6) / 2;
			const on = pick(tables).id;
			const one = booking(`b${i}`, 1 + next(4), from, from + pick([1, 1.5, 2]), [on], { isFixed: next(5) === 0 });
			if (fits([...seats, one])) seats.push(one);
		}
		const from = 17 + next(6) / 2;
		const request = ask(2 + next(5), from, from + pick([1, 1.5, 2]));
		const seatedAt = (one: SeatingBooking) => tables.map(({ id }) => ({ ...one, tableIds: [id] }));
		const wanted = seatedAt({ ...request, id: "new", tableIds: [], isFixed: false });
		const movable = seats.filter(({ isFixed }) => !isFixed);
		/** 移す予約の組（0 件・1 件・2 件）と、その行き先のすべて */
		const sets = [
			[[]],
			movable.map((a) => [a]),
			movable.flatMap((a, i) => movable.slice(i + 1).map((b) => [a, b])),
		] as SeatingBooking[][][];
		const least = sets.findIndex((ones) =>
			ones.some((leaving) => {
				const staying = seats.filter((one) => !leaving.includes(one));
				let plans = wanted.map((one) => [...staying, one]).filter(fits);
				for (const one of leaving)
					plans = plans.flatMap((plan) => seatedAt(one).map((to) => [...plan, to])).filter(fits);
				return plans.length > 0;
			}),
		);
		const answer = new SeatingPlan({ tables, bookings: seats }).tryPlace(request);
		assert.equal(answer.ok ? answer.moves.length : -1, least, JSON.stringify({ tables, seats, request }));
		if (!answer.ok) counts.full += 1;
		else if (answer.moves.length === 0) counts.open += 1;
		else if (answer.moves.some(({ from: [a], to: [b] }) => a[0] === "C" && b[0] === "C")) counts.toCounter += 1;
		else counts.toTable += 1;
	}
	// 別のカウンターへ移る例と、満席の例が、どちらも十分な数だけ出ている
	assert.ok(counts.toCounter > 60 && counts.full > 100, JSON.stringify(counts));
});

test("カウンターから退いてもらう組み合わせも、探索の上限に数える", () => {
	// 60 席のカウンターに 2 名が 30 組。テーブル席は無いので、だれも移れない
	const plan = new SeatingPlan({
		tables: [table("C", 60, { isShared: true })],
		bookings: Array.from({ length: 30 }, (_, i) => booking(`r${i}`, 2, 18, 20, ["C"])),
	});
	const place = (partySize: number, maxSteps: number) =>
		plan.tryPlace(ask(partySize, 18, 20), { maxMoves: 2, maxSteps });
	// 4 名の席を空ける 2 組の組み合わせは 435 通り
	assert.deepEqual(place(4, 200), { ok: false, reason: "search_limit" });
	assert.deepEqual(place(4, 2_000), { ok: false, reason: "full" });
	// 2 組が退いても 4 席しか空かないので、10 名の席は組み合わせを調べずに «満席» と答える
	assert.deepEqual(place(10, 200), { ok: false, reason: "full" });
});

test("60 卓を超える店舗でも、入る時刻を «調べ切れなかった» と答えない", () => {
	// 6 名卓 40・4 名卓 21・2 名卓 1。最後の 6 名卓だけが 4 名で、その行き先は最後の 4 名卓（2 名が使用中）
	const id = (kind: string, i: number) => `${kind}${String(i).padStart(2, "0")}`;
	const sixes = Array.from({ length: 40 }, (_, i) => id("A", i));
	const fours = Array.from({ length: 21 }, (_, i) => id("B", i));
	const plan = new SeatingPlan({
		tables: [...sixes.map((x) => table(x, 6)), ...fours.map((x) => table(x, 4)), table("Z", 2)],
		bookings: [
			...sixes.map((x, i) => booking(`on-${x}`, i === 39 ? 4 : 5, 18, 20, [x])),
			...fours.map((x, i) => booking(`on-${x}`, i === 20 ? 2 : 4, 18, 20, [x])),
		],
	});
	assert.deepEqual(plan.tryPlace(ask(6, 18, 20)), {
		ok: true,
		tableIds: ["A39"],
		moves: [
			{ bookingId: "on-A39", from: ["A39"], to: ["B20"] },
			{ bookingId: "on-B20", from: ["B20"], to: ["Z"] },
		],
	});
});

test("連結とカウンターのある 300 卓の混んだ日でも、入る時刻を «調べ切れなかった» と答えない", () => {
	const plan = new SeatingPlan({ ...mockStore(150, 150, 30), bookings: [] });
	for (const request of mockDay(1_100, 0, 2)) {
		const result = plan.tryPlace(request, { maxMoves: 0, maxSteps: 1_000 });
		if (result.ok) plan.apply({ ...request, isFixed: false }, result);
	}
	const counts = { open: 0, moved: 0, full: 0, search_limit: 0, no_table_for_party: 0 };
	for (const partySize of [2, 4, 6]) {
		for (let i = 0; i < 19; i++) {
			// 手数は計算機の速さによらない。店舗で使う上限の 5 分の 1 でも足りることで、探索が膨らむ変更を見つける
			const result = plan.tryPlace(ask(partySize, 17 + i / 4, 19 + i / 4), { maxMoves: 2, maxSteps: 20_000 });
			counts[!result.ok ? result.reason : result.moves.length > 0 ? "moved" : "open"] += 1;
		}
	}
	assert.equal(counts.search_limit, 0, JSON.stringify(counts));
	assert.ok(counts.moved > 0 && counts.full > 20, JSON.stringify(counts));
});

test("カウンターから退いてもらう組は、全部の組み合わせを数え直した答えと必ず同じ", () => {
	/** 組み合わせごとに、座っている全員を時刻ごとに数え直す */
	class Recounting extends SeatingPlan {
		override departuresFromShared(...args: Parameters<SeatingPlan["departuresFromShared"]>) {
			const [item, { option, occupants }, movesLeft, trial, canMove] = args;
			const staying = occupants.filter((other) => !trial.lifted.has(other.id));
			const settled = [...trial.seated.values()]
				.filter(({ tableIds }) => tableIds.includes(option.tableIds[0]))
				.map(({ item: other }) => other);
			const fits = (leaving: readonly (typeof item)[]) => {
				const others = [...staying.filter((other) => !leaving.includes(other)), ...settled];
				return [item, ...others].every(({ startMs }) => {
					if (startMs < item.startMs || item.endMs <= startMs) return true;
					const seated = others.filter((other) => other.startMs <= startMs && startMs < other.endMs);
					return seated.reduce((sum, { partySize }) => sum + partySize, item.partySize) <= option.maxParty;
				});
			};
			let sets: (typeof item)[][] = [[]];
			const movable = staying
				.filter(canMove)
				.sort((a, b) => a.partySize - b.partySize || a.startMs - b.startMs || (a.id < b.id ? -1 : 1));
			const found: (typeof item)[][] = [];
			for (let size = 0; size <= movesLeft; size++) {
				found.push(
					...sets.filter((set) => fits(set) && set.every((one) => !fits(set.filter((other) => other !== one)))),
				);
				sets = sets.flatMap((set) =>
					movable
						.slice(set.length === 0 ? 0 : movable.indexOf(set[set.length - 1]) + 1)
						.map((other) => [...set, other]),
				);
			}
			return found.map((set) =>
				[...set].sort((a, b) => b.partySize - a.partySize || a.startMs - b.startMs || (a.id < b.id ? -1 : 1)),
			);
		}
	}
	const next = randomOf(3);
	const pick = <T>(items: readonly T[]): T => items[next(items.length)];
	const counts = { moved: 0, both: 0, full: 0 };
	for (let round = 0; round < 3000; round++) {
		const tables = [
			table("C", 6 + next(10), { isShared: true, priority: 900 }),
			...Array.from({ length: 2 + next(4) }, (_, i) => table(`T${i}`, pick([2, 2, 4]))),
		];
		const bookings = Array.from({ length: 3 + next(12) }, (_, i) => {
			const from = 17 + next(12) / 4;
			const on = next(6) ? "C" : tables[1 + next(tables.length - 1)].id;
			return booking(`b${i}`, 1 + next(5), from, from + pick([1, 1.5, 2]), [on], {
				isFixed: next(6) === 0,
				isReluctant: next(6) === 0,
			});
		});
		const from = 17 + next(12) / 4;
		const request = ask(1 + next(6), from, from + pick([1, 1.5, 2]));
		const input = { tables, bookings };
		const limits = { maxMoves: 2, maxSteps: 1_000_000 };
		const answer = new SeatingPlan(input).tryPlace(request, limits);
		assert.deepEqual(answer, new Recounting(input).tryPlace(request, limits), JSON.stringify({ input, request }));
		if (!answer.ok) counts.full += 1;
		else if (answer.moves.some(({ from: [id] }) => id === "C")) counts[answer.moves.length > 1 ? "both" : "moved"] += 1;
	}
	// カウンターから 1 組・2 組が移る例と、満席の例が、どれも十分な数だけ出ている
	assert.ok(counts.moved > 80 && counts.both > 30 && counts.full > 300, JSON.stringify(counts));
});

/** #2298 で改訂する前の計算。空き時間を見ず、カウンターの予約を移さない */
class PlanBefore2298 extends SeatingPlan {
	override gapOf(): number {
		return 0;
	}
	override departuresFromShared(...args: Parameters<SeatingPlan["departuresFromShared"]>) {
		const [item, candidate, , trial, canMove] = args;
		return super.departuresFromShared(item, candidate, 0, trial, canMove);
	}
}

test("予約なしの来店が 3 割ある日でも、改訂の前より受けられる組数が減らない", () => {
	const DAYS = 100;
	const total = { before: { groups: 0, covers: 0, moves: 0 }, after: { groups: 0, covers: 0, moves: 0 } };
	const lines: string[] = [];
	for (const [name, store, asked] of [
		["2 名卓 8・4 名卓 6", mockStore(8, 6), 25],
		["2 名卓 10・4 名卓 10", mockStore(10, 10), 36],
		["4 名卓 10", mockStore(0, 10), 23],
		["2 名卓 4・4 名卓 3・カウンター 8 席", mockStore(4, 3, 8), 16],
	] as const) {
		const sum = { before: { groups: 0, covers: 0, moves: 0 }, after: { groups: 0, covers: 0, moves: 0 } };
		for (let day = 1; day <= DAYS; day++) {
			const requests = mockDay(asked, 30, day);
			for (const [when, Plan] of [
				["before", PlanBefore2298],
				["after", SeatingPlan],
			] as const) {
				const result = receive(store, requests, Plan);
				assertSeated(store.tables, result.bookings);
				for (const key of ["groups", "covers", "moves"] as const) {
					sum[when][key] += result[key];
					total[when][key] += result[key];
				}
			}
		}
		const text = (r: typeof sum.before) => `${r.groups} 組・${r.covers} 名・移した予約 ${r.moves} 件`;
		lines.push(`${name}（申込み ${asked * DAYS} 組）: 改訂前 ${text(sum.before)} → 改訂後 ${text(sum.after)}`);
		assert.ok(sum.after.groups >= sum.before.groups, lines[lines.length - 1]);
		assert.ok(sum.after.covers >= sum.before.covers, lines[lines.length - 1]);
	}
	// 同じなら、改訂が効いていない（比較の片方が改訂前になっていない）
	assert.ok(total.after.groups > total.before.groups && total.after.moves !== total.before.moves);
	if (process.env.SHOW_SEATING) console.log(lines.join("\n"));
});

/** 卓の重なりと定員超えが無いこと */
function assertSeated(tables: readonly SeatingTable[], bookings: readonly SeatingBooking[]): void {
	for (const { id, isShared, maxParty } of tables) {
		const on = bookings.filter((b) => b.tableIds.includes(id));
		for (const b of on) {
			const together = on.filter((other) => other.startMs <= b.startMs && b.startMs < other.endMs);
			if (!isShared) assert.equal(together.length, 1, `${id} が重なる`);
			else assert.ok(together.reduce((sum, other) => sum + other.partySize, 0) <= maxParty, `${id} の席数を超える`);
		}
	}
}

test("席の希望・止めた卓・大きすぎる人数", () => {
	const tables = [table("T1", 4), table("R1", 4, { seatTypeId: "room" })];
	const plan = new SeatingPlan({
		tables,
		bookings: [],
		blocks: [{ tableId: "R1", startMs: 12 * HOUR, endMs: 15 * HOUR }],
	});
	assert.deepEqual(plan.tryPlace(ask(2, 18, 20, "room")), { ok: true, tableIds: ["R1"], moves: [] });
	assert.deepEqual(plan.tryPlace(ask(2, 13, 14, "room")), { ok: false, reason: "full" });
	assert.deepEqual(plan.tryPlace(ask(20, 18, 20)), { ok: false, reason: "no_table_for_party" });
	assert.deepEqual(plan.tryPlace({ ...ask(2, 18, 20), allowedTableIds: new Set(["R1"]) }), {
		ok: true,
		tableIds: ["R1"],
		moves: [],
	});
});

/** 再現できる乱数 */
function random(seed: number) {
	return () => {
		seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
		return seed / 2_147_483_648;
	};
}

test("ばらばらな 60 日ぶんで、重なり・固定の移動・定員超えが 1 件も出ない", () => {
	for (let seed = 1; seed <= 60; seed++) {
		const next = random(seed);
		const pick = (n: number) => Math.floor(next() * n);
		const tables = Array.from({ length: 10 }, (_, i) => table(`T${i}`, [2, 2, 4, 4, 6][i % 5]));
		const groups: SeatingTableGroup[] = [
			{ id: "g1", tableIds: ["T2", "T3"], minParty: 5, maxParty: 8, priority: 1 },
			{ id: "g2", tableIds: ["T7", "T8"], minParty: 5, maxParty: 8, priority: 1 },
		];
		const plan = new SeatingPlan({ tables, groups, bookings: [] });
		const accepted: { id: string; partySize: number; startMs: number; endMs: number; isFixed: boolean }[] = [];
		const fixedAt = new Map<string, string>();
		for (let i = 0; i < 40; i++) {
			const from = 17 + pick(16) / 4;
			const request = ask(1 + pick(7), from, from + 1.5 + pick(3) / 2);
			const result = plan.tryPlace(request);
			if (!result.ok) continue;
			const item = { id: `r${i}`, ...request, isFixed: pick(4) === 0 };
			plan.apply(item, result);
			accepted.push(item);
			if (item.isFixed) fixedAt.set(item.id, result.tableIds.join());
		}
		assert.ok(accepted.length > 5);
		for (const a of accepted) {
			const seats = plan.assignmentOf(a.id)!;
			const capacity = seats.length === 2 ? 8 : tables.find((candidate) => candidate.id === seats[0])!.maxParty;
			assert.ok(a.partySize <= capacity);
			if (fixedAt.has(a.id)) assert.equal(seats.join(), fixedAt.get(a.id));
			for (const b of accepted) {
				if (a === b || a.startMs >= b.endMs || b.startMs >= a.endMs) continue;
				assert.ok(!plan.assignmentOf(b.id)!.some((id) => seats.includes(id)), `seed ${seed}: ${a.id} と ${b.id}`);
			}
		}
	}
});

test("数えて «満席» と言い切る近道と、行き先の無い席を外す近道は、全部を試した答えと必ず同じ", () => {
	class Exhaustive extends SeatingPlan {
		override isPackedFor(): boolean {
			return false;
		}
		override canSettle(): boolean {
			return true;
		}
	}
	let seed = 7;
	const random = (n: number) => {
		seed = (seed * 48271) % 2147483647;
		return seed % n;
	};
	const pick = <T>(items: readonly T[]): T => items[random(items.length)];
	const counts = { ok: 0, shortcut: 0, full: 0 };
	for (let round = 0; round < 3000; round++) {
		const tables = Array.from({ length: 2 + random(5) }, (_, i) =>
			table(`T${i}`, pick([2, 2, 4, 6]), { isShared: random(6) === 0, seatTypeId: pick(["table", "room"]) }),
		);
		const groups: SeatingTableGroup[] = random(2)
			? [
					{
						id: "G",
						tableIds: ["T0", "T1"],
						minParty: 1,
						maxParty: tables[0].maxParty + tables[1].maxParty,
						priority: 100,
					},
				]
			: [];
		const blocks = random(4) ? [] : [{ tableId: pick(tables).id, startMs: 18 * HOUR, endMs: 19 * HOUR }];
		// 店の人が重ねた組・小さい卓に無理に入れた組・使えなくなった卓（X）を含む組も混ぜる
		const bookings = Array.from({ length: 1 + random(9) }, (_, i) => {
			const from = 17 + random(8) / 2;
			const on = random(5) || groups.length === 0 ? [pick(tables).id] : ["T0", "T1"];
			if (random(9) === 0) on.push("X");
			return booking(`b${i}`, 1 + random(6), from, from + pick([1, 1.5, 2]), on, {
				isFixed: random(4) === 0,
				isReluctant: random(4) === 0,
				seatTypeId: random(5) ? null : pick(["table", "room"]),
			});
		});
		const from = 17 + random(8) / 2;
		const request = ask(1 + random(6), from, from + pick([1, 1.5, 2]), random(4) ? null : "table");
		const input = { tables, groups, blocks, bookings };
		const plan = new SeatingPlan(input);
		const limits = { maxMoves: 2 + (round % 2), maxSteps: 1_000_000 };
		const answer = plan.tryPlace(request, limits);
		assert.deepEqual(answer, new Exhaustive(input).tryPlace(request, limits), JSON.stringify({ input, request }));
		if (answer.ok) counts.ok += 1;
		else if (plan.isPackedFor(request)) counts.shortcut += 1;
		else counts.full += 1;
	}
	// どの答えも十分な数だけ出ている（片寄った例だけで «同じ» と言わない）
	assert.ok(counts.ok > 300 && counts.shortcut > 300, JSON.stringify(counts));
});
