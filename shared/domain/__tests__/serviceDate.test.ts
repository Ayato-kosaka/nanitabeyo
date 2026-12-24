import test from "node:test";
import assert from "node:assert/strict";
import { addDays, dayOfWeek, formatMinute, toInstant, toServiceTime } from "../serviceDate";

test("深夜 1:30 の予約は前日の営業に入る", () => {
	const at = toInstant("2026-12-24", 25 * 60 + 30, "Asia/Tokyo");
	assert.equal(at.toISOString(), "2026-12-24T16:30:00.000Z");
	assert.deepEqual(toServiceTime(at, "Asia/Tokyo", 29), { serviceDate: "2026-12-24", minute: 1530 });
	// 日をまたがない店（24 時で切る）では翌日になる
	assert.deepEqual(toServiceTime(at, "Asia/Tokyo", 24), { serviceDate: "2026-12-25", minute: 90 });
});

test("年・月・うるう日をまたぐ", () => {
	assert.equal(addDays("2026-12-31", 1), "2027-01-01");
	assert.equal(addDays("2028-03-01", -1), "2028-02-29");
	assert.equal(dayOfWeek("2026-12-24"), 4);
	assert.equal(formatMinute(1530), "25:30");
	assert.equal(formatMinute(545), "9:05");
});

test("夏時間の切り替え日でも往復で一致する", () => {
	for (const date of ["2026-03-29", "2026-10-25", "2026-07-01"]) {
		for (const minute of [600, 1140, 1500]) {
			const back = toServiceTime(toInstant(date, minute, "Europe/Paris"), "Europe/Paris", 29);
			assert.deepEqual(back, { serviceDate: date, minute }, `${date} ${minute}`);
		}
	}
});
