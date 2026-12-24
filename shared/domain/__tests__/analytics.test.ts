import test from "node:test";
import assert from "node:assert/strict";
import {
	changePercent,
	chooseWeekAction,
	daysIn,
	isRecorded,
	ratePercent,
	spanBefore,
	spanLastYear,
	weekEnding,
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
const peak = { dayOfWeek: 5, hour: 19 };

test("次にやることは 1 つだけ。売上を逃している度合いの順に選ぶ", () => {
	const all = facts({
		isWebOpen: false,
		isWaitlistOpen: false,
		declined: { groups: 6, peak },
		noShow: { groups: 4, base: 40 },
		upcoming: [{ date: "2026-12-29", people: 2, usualPeople: 20 }],
		hasMenu: false,
		photoCount: 0,
	});
	const steps: Partial<WeekFacts>[] = [
		{ isWebOpen: true },
		{ isWaitlistOpen: true },
		{ declined: { groups: 0, peak: null } },
		{ noShow: { groups: 0, base: 40 } },
		{ upcoming: [] },
		{ hasMenu: true },
		{ photoCount: 5 },
	];
	let now = all;
	const kinds = [chooseWeekAction(now).kind];
	for (const step of steps) {
		now = { ...now, ...step };
		kinds.push(chooseWeekAction(now).kind);
	}
	assert.deepEqual(kinds, [
		"reopen_web",
		"open_waitlist",
		"add_seats",
		"reduce_no_show",
		"fill_day",
		"publish_menu",
		"add_photos",
		"none",
	]);
});

test("偶然の範囲の数では言わない", () => {
	assert.equal(chooseWeekAction(facts({ declined: { groups: 2, peak } })).kind, "none");
	assert.equal(chooseWeekAction(facts({ noShow: { groups: 1, base: 4 } })).kind, "none");
	assert.equal(chooseWeekAction(facts({ noShow: { groups: 2, base: 41 } })).kind, "none");
	const day = { date: "2026-12-29", people: 0, usualPeople: 7 };
	assert.equal(chooseWeekAction(facts({ upcoming: [day] })).kind, "none");
	assert.equal(chooseWeekAction(facts({ upcoming: [{ ...day, people: 14, usualPeople: 20 }] })).kind, "none");
	// 店のページと結び付いていない店舗に、メニューや写真を勧めない
	assert.equal(chooseWeekAction(facts({ isLinked: false, hasMenu: false, photoCount: 0 })).kind, "none");
});

test("空いている日は、いつもとの差がいちばん大きい日を選ぶ", () => {
	const upcoming = [
		{ date: "2026-12-28", people: 10, usualPeople: 20 },
		{ date: "2026-12-29", people: 4, usualPeople: 20 },
		{ date: "2026-12-30", people: 5, usualPeople: 10 },
	];
	assert.deepEqual(chooseWeekAction(facts({ upcoming, hasCoupon: true })), {
		kind: "fill_day",
		date: "2026-12-29",
		people: 4,
		usualPeople: 20,
		hasCoupon: true,
	});
});
