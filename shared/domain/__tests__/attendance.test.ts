import assert from "node:assert/strict";
import { test } from "node:test";
import { attendanceBasis, type AttendanceConditions, type AttendanceRecord } from "../attendance";

const base: AttendanceConditions = { lead: "within_3", party: "one_or_two", route: "web", isSecured: false };
const record = (extra: Partial<AttendanceRecord>): AttendanceRecord => ({
	...base,
	total: 10,
	noShow: 0,
	cancelled: 0,
	...extra,
});

test("同じ条件の件数が足りれば、その割合を使う", () => {
	const found = attendanceBasis(
		[record({ total: 40, noShow: 4, cancelled: 8 }), record({ route: "phone", total: 500 })],
		base,
	);
	assert.deepEqual(found.matched, ["isSecured", "lead", "party", "route"]);
	assert.deepEqual([found.total, found.noShowRate, found.cancelRate], [40, 0.1, 0.2]);
});

test("足りなければ条件を外して数え、何をそろえたかを返す", () => {
	const records = [
		record({ total: 10, noShow: 1 }),
		record({ route: "phone", total: 10, noShow: 2 }),
		record({ party: "five_or_more", total: 20, noShow: 1 }),
		// 前払いのある予約は来るので、混ぜない
		record({ isSecured: true, total: 900 }),
	];
	const found = attendanceBasis(records, base);
	assert.deepEqual([found.matched, found.total, found.noShowRate], [["isSecured", "lead"], 40, 0.1]);
});

test("店の全部を数えても足りなければ、件数だけを返して割合は出さない", () => {
	const found = attendanceBasis([record({ noShow: 5 })], base);
	assert.deepEqual([found.matched, found.total, found.noShow, found.noShowRate], [[], 10, 5, null]);
	assert.equal(attendanceBasis([], base).cancelRate, null);
});
