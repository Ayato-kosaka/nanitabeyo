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

test("今月の確定分は翌月の、規則の版で決めた日に振り込む。年末は翌年 1 月になる", () => {
	assert.equal(payoutDate(at("2026-12-25T12:00:00"), 15), "2027-01-15");
	assert.equal(payoutDate(at("2026-12-01T00:00:00"), 15), "2027-01-15");
	// 31 日から数えても、短い月を飛ばさない
	assert.equal(payoutDate(at("2027-01-31T23:59:59"), 15), "2027-02-15");
	assert.equal(payoutDate(at("2027-01-31T23:59:59"), 28), "2027-02-28");
});

test("締めた月の分は、締めた月から数える。翌月 15 日を過ぎて承認しても、予定日は動かない", () => {
	assert.equal(payoutDate(at("2027-01-03T12:00:00"), 15, "2026-12-01"), "2027-01-15");
	assert.equal(payoutDate(at("2027-01-20T12:00:00"), 15, "2026-12-01"), "2027-01-15");
});
