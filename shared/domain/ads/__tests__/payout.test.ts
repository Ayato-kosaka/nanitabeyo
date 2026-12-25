import test from "node:test";
import assert from "node:assert/strict";
import { payoutDate, payoutPeriod, payoutSplit, type PayoutRule } from "../payout";

/** 日本時間の日時 */
const at = (text: string) => new Date(`${text}+09:00`);
const rule: PayoutRule = { payoutDay: 15, minPayoutMinor: 3000, payoutFeeFixedMinor: 495, payoutFeeRateBp: 55 };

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

test("振込手数料は投稿者の負担。固定額と、入金する額に対する率で見積もる", () => {
	assert.deepEqual(payoutSplit(3000, rule), { feeMinor: 509, netMinor: 2491 });
	assert.deepEqual(payoutSplit(3200, rule), { feeMinor: 510, netMinor: 2690 });
	assert.deepEqual(payoutSplit(3000, { ...rule, payoutFeeFixedMinor: 0, payoutFeeRateBp: 0 }), {
		feeMinor: 0,
		netMinor: 3000,
	});
});

test("最低額に満たない報酬と、手数料を引くと残らない報酬は、振り込まずに翌月へ繰り越す", () => {
	assert.equal(payoutSplit(2999, rule), null);
	assert.equal(payoutSplit(0, { ...rule, minPayoutMinor: 0 }), null);
	assert.equal(payoutSplit(-100, { ...rule, minPayoutMinor: 0 }), null);
	assert.equal(payoutSplit(495, { ...rule, minPayoutMinor: 0 }), null);
	assert.deepEqual(payoutSplit(497, { ...rule, minPayoutMinor: 0 }), { feeMinor: 496, netMinor: 1 });
});

test("どの額でも、手数料と入金額の合計は報酬の額と一致する", () => {
	for (let gross = 3000; gross < 60_000; gross += 137) {
		const { feeMinor, netMinor } = payoutSplit(gross, rule)!;
		assert.equal(feeMinor + netMinor, gross);
		assert.ok(feeMinor >= rule.payoutFeeFixedMinor && netMinor > 0);
	}
});
