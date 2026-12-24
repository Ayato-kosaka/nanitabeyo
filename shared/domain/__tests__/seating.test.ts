import test from "node:test";
import assert from "node:assert/strict";
import { SeatingPlan, type SeatingBooking, type SeatingTable, type SeatingTableGroup } from "../seating";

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

test("数えて «満席» と言い切る近道は、全部を試した答えと必ず同じ", () => {
	class Exhaustive extends SeatingPlan {
		override isPackedFor(): boolean {
			return false;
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
		// 店の人が重ねた組・小さい卓に無理に入れた組も混ぜる
		const bookings = Array.from({ length: 1 + random(9) }, (_, i) => {
			const from = 17 + random(8) / 2;
			const on = random(5) || groups.length === 0 ? [pick(tables).id] : ["T0", "T1"];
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
		const limits = { maxMoves: 3, maxSteps: 1_000_000 };
		const answer = plan.tryPlace(request, limits);
		assert.deepEqual(answer, new Exhaustive(input).tryPlace(request, limits), JSON.stringify({ input, request }));
		if (answer.ok) counts.ok += 1;
		else if (plan.isPackedFor(request)) counts.shortcut += 1;
		else counts.full += 1;
	}
	// どの答えも十分な数だけ出ている（片寄った例だけで «同じ» と言わない）
	assert.ok(counts.ok > 300 && counts.shortcut > 300, JSON.stringify(counts));
});
