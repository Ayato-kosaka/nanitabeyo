import test from "node:test";
import assert from "node:assert/strict";
import { BUSINESS_TYPES, planFloor, RECEPTION_TEMPLATES, SEAT_LIMITS, weekFromPattern } from "../storeSetup";
import { findHoursIssues } from "../storeHours";

const counts = { counterSeats: 0, tablesOfTwo: 0, tablesOfFour: 0, privateRooms: 0, privateRoomSeats: 6 };

test("席の数から、卓・つなげる組・配置図ができる", () => {
	const plan = planFloor({ ...counts, counterSeats: 8, tablesOfTwo: 2, tablesOfFour: 3, privateRooms: 1 });
	assert.deepEqual(
		plan.tables.map((table) => [table.name, table.minParty, table.maxParty]),
		[
			["カウンター", 1, 8],
			["T1", 1, 2],
			["T2", 1, 2],
			["T3", 1, 4],
			["T4", 1, 4],
			["T5", 1, 4],
			["個室1", 2, 6],
		],
	);
	assert.deepEqual(plan.groups, [
		{ tableNames: ["T1", "T2"], minParty: 3, maxParty: 4 },
		{ tableNames: ["T3", "T4"], minParty: 5, maxParty: 8 },
		{ tableNames: ["T4", "T5"], minParty: 5, maxParty: 8 },
	]);
	assert.deepEqual(
		plan.seatTypes.map((type) => type.name),
		["テーブル", "カウンター", "個室"],
	);
});

test("いちばん多い席でも、卓が重ならず図に収まり、名前が重ならない", () => {
	const plan = planFloor({ ...SEAT_LIMITS, privateRoomSeats: 40 });
	assert.equal(new Set(plan.tables.map((table) => table.name)).size, plan.tables.length);
	for (const [index, a] of plan.tables.entries()) {
		assert.ok(a.posX + a.width <= plan.width && a.posY + a.height <= plan.height, a.name);
		for (const b of plan.tables.slice(index + 1)) {
			const isApart =
				a.posX + a.width <= b.posX ||
				b.posX + b.width <= a.posX ||
				a.posY + a.height <= b.posY ||
				b.posY + b.height <= a.posY;
			assert.ok(isApart, `${a.name} と ${b.name}`);
		}
	}
	assert.ok(plan.height <= 10_000);
});

test("業態の型と時間の型は、そのまま保存できる", () => {
	for (const type of BUSINESS_TYPES) {
		const { durations } = RECEPTION_TEMPLATES[type];
		assert.equal(durations[0]!.minParty, 1);
		durations.slice(1).forEach((row, index) => assert.equal(row.minParty, durations[index]!.maxParty + 1));
		assert.equal(durations.at(-1)!.maxParty, 99);
	}
	const week = weekFromPattern("lunch_and_night", [1]);
	assert.deepEqual(week[1], []);
	assert.equal(week[2]!.length, 2);
	assert.deepEqual(findHoursIssues(week), []);
});
