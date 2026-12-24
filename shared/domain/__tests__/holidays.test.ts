import test from "node:test";
import assert from "node:assert/strict";
import { japaneseHolidayName, japaneseHolidays } from "../holidays";

test("2026 年と 2027 年の祝日（振替休日・国民の休日を含む）", () => {
	const days = (year: number) => [...japaneseHolidays(year).keys()].map((date) => date.slice(5));
	assert.deepEqual(days(2026), [
		"01-01",
		"01-12",
		"02-11",
		"02-23",
		"03-20",
		"04-29",
		"05-03",
		"05-04",
		"05-05",
		"05-06",
		"07-20",
		"08-11",
		"09-21",
		"09-22",
		"09-23",
		"10-12",
		"11-03",
		"11-23",
	]);
	assert.deepEqual(days(2027), [
		"01-01",
		"01-11",
		"02-11",
		"02-23",
		"03-21",
		"03-22",
		"04-29",
		"05-03",
		"05-04",
		"05-05",
		"07-19",
		"08-11",
		"09-20",
		"09-23",
		"10-11",
		"11-03",
		"11-23",
	]);
	assert.equal(japaneseHolidayName("2026-09-22"), "国民の休日");
	assert.equal(japaneseHolidayName("2026-05-06"), "振替休日");
	assert.equal(japaneseHolidayName("2026-12-25"), null);
});

test("春分・秋分は暦の計算と合う（2024〜2035 年）", () => {
	const spring = [20, 20, 20, 21, 20, 20, 20, 21, 20, 20, 20, 21];
	const autumn = [22, 23, 23, 23, 22, 23, 23, 23, 22, 23, 23, 23];
	for (let i = 0; i < spring.length; i++) {
		assert.equal(japaneseHolidayName(`${2024 + i}-03-${spring[i]}`), "春分の日", String(2024 + i));
		assert.equal(japaneseHolidayName(`${2024 + i}-09-${autumn[i]}`), "秋分の日", String(2024 + i));
	}
});
