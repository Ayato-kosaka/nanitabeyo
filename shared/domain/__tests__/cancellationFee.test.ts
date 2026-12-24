import test from "node:test";
import assert from "node:assert/strict";
import {
	buildTerms,
	checkPolicy,
	feeSchedule,
	needsNewConsent,
	previewCancel,
	quoteFee,
	refundQuote,
	termsFromJson,
	termsToJson,
	type CancellationPolicy,
	type CancellationTerms,
	type VisitTime,
} from "../cancellationFee";
import { mulDiv } from "../money";
import { toInstant } from "../serviceDate";

// 金額はすべて架空の数
const at = (date: string, hour: number, minute = 0) => toInstant(date, hour * 60 + minute, "Asia/Tokyo").getTime();
const visit: VisitTime = {
	startMs: at("2026-12-25", 19),
	serviceDate: "2026-12-25",
	timeZone: "Asia/Tokyo",
	dayEndHour: 29,
};
const policy: CancellationPolicy = {
	kind: "card_guarantee",
	amountMinor: null,
	amountPer: "person",
	tiers: [
		{ unit: "day", before: 3, rateBp: 3000 },
		{ unit: "day", before: 1, rateBp: 5000 },
		{ unit: "day", before: 0, rateBp: 8000 },
	],
	noShowRateBp: 10_000,
	averageSpendMinor: 777,
	basisNote: "食材を前の日に仕入れるため",
};
const booking = { partySize: 4, courseTotalMinor: null, currency: "JPY" };
const terms = buildTerms(policy, booking)!;
const guest = { kind: "cancelled", by: "guest" } as const;
const feeAt = (atMs: number, extra: object = {}) => quoteFee({ terms, visit, atMs, cause: guest, ...extra }).feeMinor;

test("率を掛ける元は、決まった額 → コースの代金 → 平均の客単価の順。上限は一番高い率", () => {
	assert.deepEqual([terms.baseMinor, terms.maxFeeMinor], [3108, 3108]);
	assert.equal(buildTerms(policy, { ...booking, courseTotalMinor: 9000 })?.baseMinor, 9000);
	assert.equal(terms.baseKind, "average");
	assert.equal(buildTerms(policy, { ...booking, courseTotalMinor: 9000 })?.baseKind, "course");
	const fixed = { ...policy, amountMinor: 1000 };
	assert.equal(buildTerms(fixed, { ...booking, courseTotalMinor: 9000 })?.baseMinor, 4000);
	assert.equal(buildTerms({ ...fixed, amountPer: "party" }, booking)?.baseMinor, 1000);
	assert.equal(buildTerms({ ...policy, noShowRateBp: 5000, tiers: [] }, booking)?.maxFeeMinor, 1554);
	assert.equal(buildTerms({ ...policy, averageSpendMinor: null }, booking), null);
	assert.equal(buildTerms({ ...policy, kind: "none" }, booking), null);
});

test("段は営業日で数える。境目の 1 分前と、その時刻で変わる", () => {
	// 29 時締めの店の «3 日前» は、3 日前の朝 5 時から
	const starts = feeSchedule(terms, visit).map((step) => step.fromMs);
	assert.deepEqual(starts, [at("2026-12-22", 5), at("2026-12-24", 5), at("2026-12-25", 5)]);
	assert.deepEqual([feeAt(starts[0] - 1), feeAt(starts[0])], [0, 932]);
	assert.deepEqual([feeAt(starts[1] - 1), feeAt(starts[1])], [932, 1554]);
	assert.deepEqual([feeAt(starts[2] - 1), feeAt(starts[2]), feeAt(visit.startMs + 600_000)], [1554, 2486, 2486]);
	// 深夜 1 時（25 時）の来店でも «当日» は同じ営業日
	const late = { ...visit, startMs: at("2026-12-25", 25) };
	assert.equal(quoteFee({ terms, visit: late, atMs: at("2026-12-26", 0, 30), cause: guest }).rateBp, 8000);
	assert.equal(quoteFee({ terms, visit: late, atMs: at("2026-12-25", 4), cause: guest }).rateBp, 5000);
});

test("時刻つきの段・時間の段", () => {
	const mixed: CancellationTerms = {
		...terms,
		tiers: [
			{ unit: "hour", before: 2, rateBp: 9000 },
			{ unit: "day", before: 1, rateBp: 5000, minute: 18 * 60 },
		],
	};
	const rate = (atMs: number) => quoteFee({ terms: mixed, visit, atMs, cause: guest }).rateBp;
	assert.deepEqual(
		[at("2026-12-24", 17, 59), at("2026-12-24", 18), at("2026-12-25", 16, 59), at("2026-12-25", 17)].map(rate),
		[0, 5000, 5000, 9000],
	);
});

test("来なかったときは専用の率。店・サイト・システムの取り消しは 0", () => {
	assert.equal(quoteFee({ terms, visit, atMs: visit.startMs, cause: { kind: "no_show" } }).feeMinor, 3108);
	for (const by of ["store", "media", "system"] as const) {
		const quote = quoteFee({ terms, visit, atMs: visit.startMs, cause: { kind: "cancelled", by } });
		assert.deepEqual([quote.feeMinor, quote.reason], [0, "not_guest_fault"]);
	}
});

test("人数が減ったときは減った人数ぶん。何度に分けても、同意した上限を越えない", () => {
	const day = at("2026-12-25", 12);
	assert.equal(feeAt(day, { cancelledCount: 1 }), 621);
	assert.equal(quoteFee({ terms, visit, atMs: day, cause: { kind: "no_show" }, cancelledCount: 2 }).feeMinor, 1554);
	// 1 名減らして請求したあとに、残り 3 名も来なかった
	const rest = quoteFee({
		terms,
		visit,
		atMs: day,
		cause: { kind: "no_show" },
		partySize: 3,
		alreadyChargedMinor: 621,
	});
	assert.deepEqual([rest.feeMinor, rest.isCapped], [2331, false]);
	const capped = quoteFee({ terms, visit, atMs: day, cause: { kind: "no_show" }, alreadyChargedMinor: 621 });
	assert.deepEqual([capped.feeMinor, capped.isCapped], [2487, true]);
	// 組でいくらの規則は、組ごと取り消したときだけ
	const party = buildTerms({ ...policy, amountMinor: 5000, amountPer: "party" }, booking)!;
	const reduced = { terms: party, visit, atMs: day, cause: guest };
	assert.deepEqual([quoteFee({ ...reduced, cancelledCount: 1 }).feeMinor, quoteFee(reduced).feeMinor], [0, 4000]);
	// 増えた人数は、もう一度同意を取るまで請求に入れない
	assert.equal(quoteFee({ terms, visit, atMs: day, cause: { kind: "no_show" }, partySize: 6 }).feeMinor, 3108);
});

test("決済会社の最低額に届かない請求はしない", () => {
	const small = quoteFee({
		terms,
		visit,
		atMs: at("2026-12-22", 12),
		cause: guest,
		cancelledCount: 1,
		minChargeMinor: 300,
	});
	assert.deepEqual([small.feeMinor, small.reason, small.rateBp], [0, "below_minimum", 3000]);
});

test("返す額は、受け取った額からキャンセル料を引く。0 未満にも、受け取りより多くもならない", () => {
	const quote = refundQuote({ capturedMinor: 10_000, refundedMinor: 1000, feeMinor: 3000 });
	assert.deepEqual([quote.refundMinor, quote.keptMinor, quote.uncollectedMinor], [6000, 3000, 0]);
	const short = refundQuote({ capturedMinor: 1000, feeMinor: 3000 });
	assert.deepEqual([short.refundMinor, short.keptMinor, short.uncollectedMinor], [0, 1000, 2000]);
	for (const q of [quote, short]) {
		assert.equal(
			q.lines.reduce((sum, line) => sum + line.amountMinor, 0),
			q.refundMinor - q.uncollectedMinor,
		);
	}
	assert.deepEqual(refundQuote({ capturedMinor: 500, feeMinor: 0 }).lines, [{ code: "captured", amountMinor: 500 }]);
	assert.throws(() => refundQuote({ capturedMinor: 100, refundedMinor: 200, feeMinor: 0 }));
});

test("押す前に «いま取り消すと» と «次に上がる時刻» を見せる", () => {
	const input = { terms, visit, atMs: at("2026-12-20", 12) };
	const preview = previewCancel(input, { capturedMinor: 3108 });
	assert.deepEqual([preview.fee.feeMinor, preview.refund.refundMinor], [0, 3108]);
	assert.deepEqual(preview.next, { fromMs: at("2026-12-22", 5), feeMinor: 932 });
	assert.equal(previewCancel({ ...input, atMs: at("2026-12-25", 12) }, { capturedMinor: 0 }).next, null);
});

test("上限が増える変更だけ、もう一度同意が要る", () => {
	const of = (partySize: number) => buildTerms(policy, { ...booking, partySize });
	assert.deepEqual(
		[needsNewConsent(terms, of(3)), needsNewConsent(terms, of(4)), needsNewConsent(terms, of(5))],
		[false, false, true],
	);
	assert.equal(needsNewConsent(terms, null), false);
});

test("公開前の検査: 書き間違いと、根拠の無い請求を止める", () => {
	assert.deepEqual(checkPolicy(policy), []);
	const tiers = (...list: CancellationPolicy["tiers"]) => checkPolicy({ ...policy, tiers: list });
	assert.deepEqual(tiers({ unit: "day", before: 3, rateBp: 5000 }, { unit: "day", before: 1, rateBp: 3000 }), [
		"rate_goes_down",
	]);
	assert.deepEqual(tiers({ unit: "day", before: 1, rateBp: 5000 }, { unit: "day", before: 1, rateBp: 5000 }), [
		"duplicate_tier",
	]);
	assert.deepEqual(tiers({ unit: "day", before: -1, rateBp: 10_001 }), [
		"rate_out_of_range",
		"before_out_of_range",
		"no_show_lower_than_tier",
	]);
	assert.deepEqual(tiers({ unit: "hour", before: 1, rateBp: 100, minute: 5 }), ["minute_out_of_range"]);
	assert.deepEqual(checkPolicy({ ...policy, basisNote: " " }), ["basis_required"]);
	assert.deepEqual(checkPolicy({ ...policy, kind: "deposit" }), ["amount_required"]);
	assert.deepEqual(checkPolicy({ ...policy, kind: "none", tiers: [{ unit: "day", before: 1, rateBp: -1 }] }), []);
});

test("保存した写しから、同じ計算ができる。形の合わない写しでは請求しない", () => {
	assert.deepEqual(termsFromJson(JSON.parse(JSON.stringify(termsToJson(terms)))), terms);
	const json = termsToJson(terms);
	const broken = [
		null,
		{},
		{ ...json, tiers: "x" },
		{ ...json, base_minor: 1.5 },
		{ ...json, base_kind: "other" },
		{ ...json, tiers: [{ unit: "week" }] },
	];
	for (const value of broken) assert.equal(termsFromJson(value), null);
});

test("整数の割り算: 途中が大きくても、負でも、1 回だけ丸める", () => {
	assert.equal(mulDiv([9_007_199_254_740_000, 9999], 10_000), 9_006_298_534_814_526);
	assert.deepEqual([mulDiv([10], 3), mulDiv([-10], 3), mulDiv([5], 2, "round"), mulDiv([7], 3, "ceil")], [3, -3, 3, 3]);
	assert.throws(() => mulDiv([1.5], 2));
	assert.throws(() => mulDiv([1], 0));
});
