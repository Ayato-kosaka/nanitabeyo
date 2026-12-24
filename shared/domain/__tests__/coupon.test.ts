import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	COUPON_AUDIENCES,
	COUPON_BENEFITS,
	checkCoupon,
	couponProgress,
	minSpendFor,
	premiumLimit,
	refuseCoupon,
	rejectVisit,
	type Coupon,
	type CouponUse,
} from "../coupon";

const coupon = (extra: Partial<Coupon> = {}): Coupon => ({
	title: "最初の一杯",
	benefitKind: "item",
	benefitMinor: 500,
	percentBp: null,
	currency: "JPY",
	minSpendMinor: 2500,
	perPartyLimit: 1,
	audience: "all",
	validFrom: "2026-12-01",
	validUntil: "2026-12-31",
	isActive: true,
	...extra,
});

test("景品の上限: 500 円の品は、会計 2,499 円以上では保存できず 2,500 円以上で保存できる", () => {
	assert.deepEqual(checkCoupon(coupon({ minSpendMinor: 2499 })), ["over_premium_limit"]);
	assert.deepEqual(checkCoupon(coupon()), []);
	// 1 組 2 個まで配るなら、合計で見る
	assert.deepEqual(checkCoupon(coupon({ perPartyLimit: 2 })), ["over_premium_limit"]);
	assert.deepEqual(checkCoupon(coupon({ perPartyLimit: 2, minSpendMinor: 5000 })), []);
	assert.deepEqual([0, 999, 1000, 1004, 1005, 3333].map(premiumLimit), [200, 200, 200, 200, 201, 666]);
	assert.deepEqual([minSpendFor(200), minSpendFor(201), minSpendFor(500), minSpendFor(500, 2)], [0, 1005, 2500, 5000]);
	for (let benefit = 1; benefit < 1500; benefit++) {
		const min = minSpendFor(benefit);
		assert.ok(benefit <= premiumLimit(min) && (min === 0 || benefit > premiumLimit(min - 1)), `${benefit}`);
	}
});

test("会計から引くクーポンは値引きなので、上限も最低の会計も要らない", () => {
	const percent = coupon({ benefitKind: "percent_off", benefitMinor: null, percentBp: 1000, minSpendMinor: 0 });
	assert.deepEqual(checkCoupon(percent), []);
	assert.deepEqual(checkCoupon(coupon({ benefitKind: "amount_off", benefitMinor: 3000, minSpendMinor: 0 })), []);
	// 1 枚に 1 種類だけ
	assert.deepEqual(checkCoupon({ ...percent, benefitMinor: 200 }), ["benefit_not_allowed"]);
	assert.deepEqual(checkCoupon({ ...percent, percentBp: 0 }), ["percent_out_of_range"]);
	assert.deepEqual(checkCoupon(coupon({ percentBp: 100 })), ["benefit_not_allowed"]);
});

test("ほかの保存できない形", () => {
	assert.deepEqual(checkCoupon(coupon({ title: "" })), ["title_length"]);
	assert.deepEqual(checkCoupon(coupon({ benefitMinor: null })), ["benefit_required"]);
	assert.deepEqual(checkCoupon(coupon({ perPartyLimit: 21 })), ["party_limit_out_of_range"]);
	assert.deepEqual(checkCoupon(coupon({ minSpendMinor: -1 })), ["min_spend_invalid"]);
	assert.deepEqual(checkCoupon(coupon({ validUntil: "2026-11-30" })), ["dates_invalid"]);
});

test("使える条件と、断る理由の順", () => {
	const use: CouponUse = {
		visitDate: "2026-12-25",
		isOwnStore: false,
		hasVisited: false,
		otherVisitDates: [],
		passesLeft: 1,
		hasCouponOnReservation: false,
		minDaysBetween: 60,
	};
	const refuse = (extra: Partial<CouponUse>, of: Partial<Coupon> = {}) =>
		refuseCoupon(coupon(of), { ...use, ...extra });
	assert.equal(refuse({}), null);
	assert.equal(refuse({}, { isActive: false }), "inactive");
	assert.deepEqual(
		[refuse({ visitDate: "2026-11-30" }), refuse({ visitDate: "2027-01-01" })],
		["not_started", "expired"],
	);
	assert.deepEqual([refuse({ visitDate: "2026-12-01" }), refuse({ visitDate: "2026-12-31" })], [null, null]);
	assert.equal(refuse({ isOwnStore: true }), "own_store");
	assert.equal(refuse({ hasCouponOnReservation: true }), "already_on_reservation");
	assert.deepEqual(
		[refuse({ hasVisited: true }), refuse({ hasVisited: true }, { audience: "first_visit" })],
		[null, "first_visit_only"],
	);
	// 60 日に 1 回。先の予約に使っている場合も数える
	assert.deepEqual(
		[refuse({ otherVisitDates: ["2026-10-26"] }), refuse({ otherVisitDates: ["2026-10-27"] })],
		[null, "used_recently"],
	);
	assert.equal(refuse({ otherVisitDates: ["2027-01-10"] }), "used_recently");
	assert.equal(refuse({ passesLeft: 0 }), "no_pass_left");
	// 枚数の決まりが無い
	assert.equal(refuse({ passesLeft: null }), null);
});

test("数えるのは、来店して会計まで済んだ組だけ", () => {
	const visit = { isVisited: true, isPosLinked: true, billMinor: 2500 };
	assert.equal(rejectVisit(coupon(), visit), null);
	assert.equal(rejectVisit(coupon(), { ...visit, billMinor: 2499 }), "below_min_spend");
	assert.equal(rejectVisit(coupon(), { ...visit, billMinor: 0 }), "not_paid");
	assert.equal(rejectVisit(coupon(), { ...visit, billMinor: null }), "bill_unknown");
	assert.equal(rejectVisit(coupon(), { ...visit, isVisited: false }), "not_visited");
	const unlinked = { ...visit, isPosLinked: false, billMinor: null };
	assert.deepEqual(
		[rejectVisit({ minSpendMinor: 0 }, unlinked), rejectVisit(coupon(), unlinked)],
		[null, "bill_unknown"],
	);
});

test("DB の CHECK と同じ規則", () => {
	const dir = join(__dirname, "../../../infra/supabase/migrations");
	const sql = readFileSync(join(dir, "20261224T0400_create_ads_schema.sql"), "utf8").replace(/\s+/g, " ");
	const quoted = (values: readonly string[]) => values.map((value) => `'${value}'`).join(", ");
	assert.ok(sql.includes(`CHECK (benefit_kind IN (${quoted(COUPON_BENEFITS)}))`));
	assert.ok(sql.includes(`CHECK (audience IN (${quoted(COUPON_AUDIENCES)}))`));
	assert.ok(sql.includes("char_length(title) BETWEEN 1 AND 60"));
	assert.ok(sql.includes("percent_bp BETWEEN 1 AND 10000"));
	assert.ok(sql.includes("per_party_limit BETWEEN 1 AND 20"));
	const limit = "GREATEST(200, CASE WHEN min_spend_minor >= 1000 THEN min_spend_minor / 5 ELSE 200 END)";
	assert.ok(sql.includes(`benefit_minor * per_party_limit <= ${limit}`));
});

test("予約の状態に付いて行く。取り消しや押し間違いを戻せば、クーポンも元に戻る", () => {
	const at = (
		status: Parameters<typeof couponProgress>[1]["status"],
		extra: Partial<Parameters<typeof couponProgress>[1]> = {},
	) => {
		const { state, reason } = couponProgress(coupon(), {
			status,
			serviceDate: "2026-12-25",
			billMinor: null,
			...extra,
		});
		return reason ? `${state}:${reason}` : state;
	};
	assert.deepEqual(
		["hold", "requested", "confirmed", "seated"].map((status) => at(status as "hold")),
		Array(4).fill("reserved"),
	);
	assert.deepEqual([at("cancelled"), at("deleted"), at("no_show")], ["released", "released", "released:not_visited"]);
	// 会計の額が分からなければ、最低の会計があるときだけ店舗が確かめる
	assert.equal(at("paid"), "check:bill_unknown");
	assert.equal(
		couponProgress(coupon({ minSpendMinor: 0 }), { status: "left", serviceDate: "2026-12-25", billMinor: null }).state,
		"used",
	);
	assert.deepEqual(
		[at("paid", { billMinor: 2500 }), at("left", { billMinor: 2499 })],
		["used", "not_used:below_min_spend"],
	);
	// 来店日を期間の外へ動かした予約は、来店しても使えない
	const late = { serviceDate: "2027-01-01", billMinor: 9000 };
	assert.deepEqual([at("confirmed", late), at("paid", late)], ["released:out_of_period", "released:out_of_period"]);
});
