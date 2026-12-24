import test from "node:test";
import assert from "node:assert/strict";
import { checkFromRow, ELIGIBILITY_CHECKS, judgeCheck, judgeRule, type StoreFacts } from "../eligibility";

// 必要な数は架空の値。実際の条件は料金の版のデータにだけ置く
const facts: StoreFacts = {
	isVerified: true,
	hoursDays: 7,
	menuItems: 12,
	pricedMenuItems: 6,
	photos: 3,
	freshDays: 20,
	posDays: null,
};
const check = (row: object, extra: Partial<StoreFacts> = {}) => {
	const { isMet, current, need } = judgeCheck(checkFromRow(row)!, { ...facts, ...extra });
	return [isMet, current, need];
};

test("条件ごとに、いまの数と必要な数を返す", () => {
	assert.deepEqual(check({ check: "verified" }), [true, 1, 1]);
	assert.deepEqual(check({ check: "verified" }, { isVerified: false }), [false, 0, 1]);
	assert.deepEqual(check({ check: "hours_days", min: 7 }), [true, 7, 7]);
	assert.deepEqual(check({ check: "photos", min: 4 }), [false, 3, 4]);
	assert.deepEqual(check({ check: "fresh_days", max: 20 }), [true, 20, 20]);
	assert.deepEqual(check({ check: "fresh_days", max: 19 }), [false, 20, 19]);
	assert.deepEqual(check({ check: "fresh_days", max: 19 }, { freshDays: null }), [false, null, 19]);
});

test("品数の少ない店舗は、全品に価格があれば満たす。メニューの無い店舗は満たさない", () => {
	const row = { check: "menu_items", min: 8 };
	assert.deepEqual(check(row), [false, 6, 8]);
	assert.deepEqual(check(row, { menuItems: 6 }), [true, 6, 6]);
	assert.deepEqual(check(row, { menuItems: 7 }), [false, 6, 7]);
	assert.deepEqual(check(row, { menuItems: 0, pricedMenuItems: 0 }), [false, 0, 8]);
});

test("POS のデータ: 直近の営業日だけを見て、障害の日を除いた割合で比べる", () => {
	const row = { check: "pos_days", min_bp: 8000, window_days: 5 };
	const day = (isMet: boolean, isExcused = false) => ({ isMet, isExcused });
	assert.deepEqual(check(row), [false, null, 1]);
	assert.deepEqual(check(row, { posDays: [] }), [false, 0, 1]);
	const four = [day(false), day(true), day(true), day(true), day(true)];
	assert.deepEqual(check(row, { posDays: four }), [true, 4, 4]);
	// 6 日前の未達は、窓の外
	assert.deepEqual(check(row, { posDays: [day(false), day(false), ...four.slice(1)] }), [true, 4, 4]);
	const outage = [day(true), day(true), day(false, true), day(false, true), day(true)];
	assert.deepEqual(check(row, { posDays: outage }), [true, 3, 3]);
	assert.deepEqual(check(row, { posDays: outage.map(({ isMet }) => day(isMet)) }), [false, 3, 4]);
});

test("割引は、全部の条件を満たした日だけ «満たした»", () => {
	const checks = [checkFromRow({ check: "verified" })!, checkFromRow({ check: "photos", min: 4 })!];
	const judged = judgeRule(checks, facts);
	assert.equal(judged.isMet, false);
	assert.deepEqual(
		judged.checks.map((result) => result.isMet),
		[true, false],
	);
	assert.equal(judgeRule(checks, { ...facts, photos: 4 }).isMet, true);
	assert.equal(judgeRule([], facts).isMet, false);
});

test("料金の版の条件を読む。範囲の外・知らない条件は null", () => {
	assert.equal(ELIGIBILITY_CHECKS.length, 6);
	for (const row of [
		null,
		{},
		{ check: "x" },
		{ check: "photos", min: 0 },
		{ check: "photos", min: 1.5 },
		{ check: "hours_days", min: 40 },
		{ check: "pos_days", min_bp: 10_001, window_days: 5 },
		{ check: "pos_days", min_bp: 100, window_days: 400 },
	]) {
		assert.equal(checkFromRow(row), null);
	}
});
