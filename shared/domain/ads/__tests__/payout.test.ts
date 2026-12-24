import test from "node:test";
import assert from "node:assert/strict";
import { payoutDate, payoutPeriod } from "../payout";

/** 日本時間の日時 */
const at = (text: string) => new Date(`${text}+09:00`);

test("締めるのは前月。月の境は日本時間の 0 時", () => {
	assert.deepEqual(payoutPeriod(at("2027-01-01T00:00:00")), {
		periodStart: "2026-12-01",
		closesAt: at("2027-01-01T00:00:00"),
	});
	assert.deepEqual(payoutPeriod(at("2026-12-31T23:59:59")), {
		periodStart: "2026-11-01",
		closesAt: at("2026-12-01T00:00:00"),
	});
});

test("前月までの確定分は今月の末日、今月の確定分は翌月の末日に振り込む", () => {
	assert.equal(payoutDate(at("2027-01-15T12:00:00"), true), "2027-01-31");
	assert.equal(payoutDate(at("2027-01-15T12:00:00"), false), "2027-02-28");
	// 31 日から数えても、短い月を飛ばさない
	assert.equal(payoutDate(at("2027-01-31T23:59:59"), false), "2027-02-28");
	assert.equal(payoutDate(at("2026-12-01T00:00:00"), false), "2027-01-31");
	assert.equal(payoutDate(at("2028-02-10T09:00:00"), true), "2028-02-29");
});
