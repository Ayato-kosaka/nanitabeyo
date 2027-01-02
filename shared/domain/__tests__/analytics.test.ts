import test from "node:test";
import assert from "node:assert/strict";
import {
	changePercent,
	compareSpan,
	daysIn,
	FACT_METRICS,
	isRecorded,
	ratePercent,
	spanBefore,
	spanLastYear,
	totalFacts,
	weekActions,
	weekEnding,
	type VisitFacts,
	type WeekFacts,
} from "../analytics";
import { dayOfWeek } from "../serviceDate";

test("期間: 7 日は両端を含み、比べる期間は曜日がそろう", () => {
	const week = weekEnding("2026-12-23");
	assert.deepEqual(week, { from: "2026-12-17", to: "2026-12-23" });
	assert.equal(daysIn(week), 7);
	assert.deepEqual(spanBefore(week), { from: "2026-12-10", to: "2026-12-16" });
	assert.deepEqual(spanBefore({ from: "2026-03-01", to: "2026-03-01" }), { from: "2026-02-28", to: "2026-02-28" });
	const lastYear = spanLastYear(week);
	assert.equal(daysIn(lastYear), 7);
	assert.equal(dayOfWeek(lastYear.from), dayOfWeek(week.from));
});

test("記録が途中から始まった期間とは比べない", () => {
	const span = { from: "2026-12-10", to: "2026-12-16" };
	assert.deepEqual(
		["2026-12-09", "2026-12-10", "2026-12-11", null].map((since) => isRecorded(span, since)),
		[true, true, false, false],
	);
});

test("割合: 分母が 0 なら出さない", () => {
	assert.deepEqual([changePercent(12, 10), changePercent(9, 10), changePercent(3, 0)], [20, -10, null]);
	assert.deepEqual([ratePercent(1, 3), ratePercent(0, 5), ratePercent(0, 0)], [33.3, 0, null]);
});

test("比べる期間: 前の期間・前の月・前年の同じ曜日", () => {
	const november = { from: "2026-11-01", to: "2026-11-30" };
	assert.deepEqual(compareSpan(november, "previous_month"), { from: "2026-10-01", to: "2026-10-31" });
	assert.deepEqual(compareSpan({ from: "2026-12-01", to: "2026-12-23" }, "previous_month"), {
		from: "2026-11-01",
		to: "2026-11-23",
	});
	// 前の月に無い日は月末にそろえる
	assert.deepEqual(compareSpan({ from: "2026-03-01", to: "2026-03-30" }, "previous_month"), {
		from: "2026-02-01",
		to: "2026-02-28",
	});
	assert.deepEqual(compareSpan(november, "previous"), spanBefore(november));
	assert.deepEqual(compareSpan(november, "last_year"), spanLastYear(november));
	assert.equal(compareSpan(november, "none"), null);
});

const counts = (extra: Partial<VisitFacts> = {}): VisitFacts => ({
	people: 0,
	groups: 0,
	requested: 0,
	cancelled: 0,
	noShow: 0,
	noShowBase: 0,
	sales: 0,
	billedPeople: 0,
	declined: 0,
	usedSeatMinutes: 0,
	openSeatMinutes: 0,
	...extra,
});

test("指標: 率は、日ごとの率の平均ではなく、足した後の値から計算する", () => {
	const total = totalFacts([
		counts({ people: 4, groups: 2, requested: 1, cancelled: 1, sales: 20000, billedPeople: 4 }),
		counts({ people: 6, groups: 2, requested: 9, noShow: 1, noShowBase: 8, sales: 10000, billedPeople: 1 }),
	]);
	assert.equal(FACT_METRICS.booked(total), 9);
	assert.equal(FACT_METRICS.cancelRate(total), 10);
	assert.equal(FACT_METRICS.noShowRate(total), 12.5);
	assert.equal(FACT_METRICS.spend(total), 6000);
	assert.equal(FACT_METRICS.occupancy(total), null);
	assert.equal(FACT_METRICS.noShowRate(counts()), null);
});

test("指標: 会計額が 1 件も無い来店を 0 円と書かない。権限が無い売上は、合計しても null のまま", () => {
	assert.equal(FACT_METRICS.sales(counts({ people: 3 })), null);
	assert.equal(FACT_METRICS.sales(counts()), 0);
	const hidden = totalFacts([counts({ people: 3, sales: null, billedPeople: null }), counts()]);
	assert.deepEqual([FACT_METRICS.sales(hidden), FACT_METRICS.spend(hidden)], [null, null]);
});

const facts = (extra: Partial<WeekFacts> = {}): WeekFacts => ({
	isLinked: true,
	isWebOpen: true,
	declined: { groups: 0, peak: null },
	isWaitlistOpen: true,
	noShow: { groups: 0, base: 40 },
	upcoming: [],
	hasCoupon: false,
	hasMenu: true,
	photoCount: 10,
	...extra,
});
const peak = { dayOfWeek: 5, hour: 19, groups: 4 };
const kindsOf = (value: WeekFacts) => weekActions(value).map((action) => action.kind);

test("条件を満たす対応を、売上を逃している度合いの順にすべて返す", () => {
	const all = facts({
		isWebOpen: false,
		isWaitlistOpen: false,
		declined: { groups: 6, peak },
		noShow: { groups: 4, base: 40 },
		upcoming: [{ date: "2026-12-29", people: 2, usualPeople: 20 }],
		hasMenu: false,
		photoCount: 0,
	});
	assert.deepEqual(kindsOf(all), [
		"reopen_web",
		"open_waitlist",
		"add_seats",
		"reduce_no_show",
		"fill_day",
		"publish_menu",
		"add_photos",
	]);
	assert.deepEqual(kindsOf(facts()), []);
	assert.deepEqual(weekActions(facts({ declined: { groups: 6, peak } })), [
		{ kind: "add_seats", groups: 6, dayOfWeek: 5, hour: 19, peakGroups: 4 },
	]);
});

test("偶然の範囲の数では言わない", () => {
	assert.deepEqual(kindsOf(facts({ declined: { groups: 2, peak } })), []);
	assert.deepEqual(kindsOf(facts({ noShow: { groups: 1, base: 4 } })), []);
	assert.deepEqual(kindsOf(facts({ noShow: { groups: 2, base: 41 } })), []);
	const day = { date: "2026-12-29", people: 0, usualPeople: 7 };
	assert.deepEqual(kindsOf(facts({ upcoming: [day] })), []);
	assert.deepEqual(kindsOf(facts({ upcoming: [{ ...day, people: 14, usualPeople: 20 }] })), []);
	// 店のページと結び付いていない店舗に、メニューや写真を勧めない
	assert.deepEqual(kindsOf(facts({ isLinked: false, hasMenu: false, photoCount: 0 })), []);
});

test("空いている日は、いつもとの差がいちばん大きい日を選ぶ", () => {
	const upcoming = [
		{ date: "2026-12-28", people: 10, usualPeople: 20 },
		{ date: "2026-12-29", people: 4, usualPeople: 20 },
		{ date: "2026-12-30", people: 5, usualPeople: 10 },
	];
	assert.deepEqual(weekActions(facts({ upcoming, hasCoupon: true })), [
		{ kind: "fill_day", date: "2026-12-29", people: 4, usualPeople: 20, hasCoupon: true },
	]);
});
