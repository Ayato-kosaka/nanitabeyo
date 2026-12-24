import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	PlanError,
	billStore,
	billingPeriodOf,
	allocateTax,
	draftInvoice,
	isRatioMet,
	planFromRow,
	reversalAmount,
	ruleStateOf,
	storeMonthOf,
	taxesOf,
	taxRateAt,
	type EligibilityDay,
	type StoreBillingInput,
	type StoreMonth,
	type TaxRate,
} from "../billing";
import { addDays } from "../serviceDate";

// 金額はすべて架空の数。実際の料金は DB のデータにだけ置く
const row = {
	currency: "JPY",
	recurring_items: [
		{ item: "base", name: "台帳", amount_minor: 1000 },
		{ item: "extra", name: "追加", amount_minor: 703, is_optional: true, is_protected: true },
	],
	usage_rates: [{ item: "call", name: "電話", unit_milli: 1500 }],
	discount_rules: [
		{
			rule: "listed",
			name: "のせる",
			applies_to: "base",
			amount_minor: 200,
			params: { kind: "eligibility", grace_days: 30, checks: [{ check: "photos", min: 2 }] },
		},
		{
			rule: "linked",
			name: "つなぐ",
			applies_to: "base",
			amount_minor: 300,
			params: { kind: "eligibility", grace_days: 30, checks: [{ check: "pos_days", min_bp: 5000, window_days: 10 }] },
		},
		{
			rule: "visits",
			name: "来店",
			applies_to: "base",
			amount_minor: 40,
			params: {
				kind: "visit_credit",
				cap_bp: 10_000,
				unlinked_cap_bp: 5000,
				linked_rule: "linked",
				requires_rule: "listed",
			},
		},
	],
};
const plan = planFromRow(row);
const month = (extra: Partial<StoreMonth> = {}): StoreMonth => ({
	isCharged: true,
	enabledItems: [],
	metRules: [],
	usage: {},
	visitCreditMinor: 0,
	adjustmentMinor: 0,
	agreements: [],
	...extra,
});
const amounts = (extra: Partial<StoreMonth>) => billStore(plan, month(extra)).lines.map((line) => line.amountMinor);

test("毎月の行・条件の割引・来店の還元・使った分", () => {
	assert.deepEqual(amounts({}), [1000]);
	assert.deepEqual(amounts({ enabledItems: ["extra"], metRules: ["listed", "linked"] }), [1000, -200, -300, 703]);
	assert.deepEqual(amounts({ metRules: ["listed", "linked"], visitCreditMinor: 120 }), [1000, -200, -300, -120]);
	// 従量は 1/1000 最小単位の単価を、まとめてから 1 回だけ切り捨てる
	assert.deepEqual(amounts({ usage: { call: 3 } }), [1000, 4]);
	assert.deepEqual(billStore(plan, month({ usage: { sms: 2, call: 0 } })).unpricedItems, ["sms"]);
});

test("来店の還元の上限: つながっている店は残り全部、つながっていない店は半分、のせていない店は無し", () => {
	const bill = (metRules: string[]) => billStore(plan, month({ metRules, visitCreditMinor: 900 }));
	assert.deepEqual(bill(["listed", "linked"]).visitCredit, { earnedMinor: 900, capMinor: 500, usedMinor: 500 });
	assert.equal(bill(["listed", "linked"]).subtotalMinor, 0);
	assert.deepEqual(bill(["listed"]).visitCredit, { earnedMinor: 900, capMinor: 400, usedMinor: 400 });
	assert.equal(bill([]).visitCredit, null);
	assert.equal(bill([]).subtotalMinor, 1000);
});

test("確定の後の取り消しは、実際に引いた差だけを次の月に足す", () => {
	assert.equal(reversalAmount({ earnedMinor: 120, capMinor: 500 }, 40), 40);
	assert.equal(reversalAmount({ earnedMinor: 900, capMinor: 500 }, 40), 0);
	assert.equal(reversalAmount({ earnedMinor: 520, capMinor: 500 }, 40), 20);
	assert.deepEqual(amounts({ visitCreditMinor: -40 }), [1000, 40]);
	assert.deepEqual(amounts({ metRules: ["listed"], visitCreditMinor: 80 - 40 }), [1000, -200, -40]);
});

test("店ごとの条件は、重なったら得な 1 つだけ。守る行には効かない", () => {
	const agreement = (amountMinor: number, appliesTo = "base") => ({ appliesTo, label: "条件", amountMinor });
	assert.deepEqual(amounts({ agreements: [agreement(-100), agreement(-250)] }), [1000, -250]);
	assert.deepEqual(amounts({ agreements: [agreement(-9999)], metRules: ["listed"] }), [1000, -200, -800]);
	assert.deepEqual(amounts({ agreements: [agreement(-100, "extra")], enabledItems: ["extra"] }), [1000, 703]);
	assert.deepEqual(amounts({ agreements: [agreement(50, "extra")], enabledItems: ["extra"] }), [1000, 703, 50]);
});

test("手の調整は台帳 → 使った分の順に引き、残りは捨てずに知らせる", () => {
	const bill = billStore(plan, month({ usage: { call: 10 }, enabledItems: ["extra"], adjustmentMinor: 1100 }));
	assert.deepEqual(
		bill.lines.map((line) => line.amountMinor),
		[1000, 703, -1000, 15, -15],
	);
	assert.deepEqual([bill.subtotalMinor, bill.unusedAdjustmentMinor], [703, 85]);
	assert.deepEqual(amounts({ adjustmentMinor: -30 }), [1000, 30]);
});

const run = (from: string, pattern: string, rule = "listed"): EligibilityDay[] =>
	[...pattern].map((mark, i) => ({ date: addDays(from, i), rule, isMet: mark === "o", isExcused: mark === "-" }));

test("条件が外れて 30 日までは割引が続き、31 日目の属する月から消える", () => {
	// 11/30 まで満たしていて、12/1 から外れた。12/30 が 30 日目、12/31 が 31 日目
	const december = billingPeriodOf("2026-12-15");
	assert.deepEqual(december, { start: "2026-12-01", end: "2027-01-01" });
	const state = (pattern: string, period = december) => ruleStateOf(run("2026-11-30", pattern), "listed", 30, period);
	assert.deepEqual(state(`o${"x".repeat(30)}`), { isMet: true, unmetDays: 30, graceDaysLeft: 0 });
	assert.equal(state(`o${"x".repeat(31)}`).isMet, false);
	// こちらの障害で判定できなかった日は数えない
	assert.equal(state(`o${"x".repeat(30)}-`).isMet, true);
	// 途中で満たし直せば、その月から割り引く
	assert.equal(state(`o${"x".repeat(30)}o`).isMet, true);
	// 後の月の判定は、その月に影響しない
	assert.equal(state(`o${"x".repeat(60)}`, billingPeriodOf("2026-11-30")).isMet, true);
	assert.deepEqual(state("xxx"), { isMet: false, unmetDays: null, graceDaysLeft: 0 });
	assert.equal(ruleStateOf(run("2026-12-01", "x".repeat(10) + "o"), "listed", 30, december).isMet, true);
});

test("«営業日の 80% 以上»: 数えない日を除いて比べる", () => {
	assert.equal(isRatioMet(run("2026-12-01", "ooooxxxxxx"), 8000), false);
	assert.equal(isRatioMet(run("2026-12-01", "oooox-----"), 8000), true);
	assert.equal(isRatioMet(run("2026-12-01", "oooxx"), 8000), false);
	assert.equal(isRatioMet(run("2026-12-01", "---"), 8000), false);
});

const taxRates: TaxRate[] = [
	{ category: "standard", validFrom: "2019-10-01", rateBp: 1000 },
	{ category: "food", validFrom: "2019-10-01", rateBp: 800 },
	{ category: "food", validFrom: "2027-04-01", rateBp: 100 },
];
const input = (storeId: string, extra: Partial<StoreBillingInput> = {}): StoreBillingInput => ({
	storeId,
	subscriptionId: null,
	plan,
	enabledItems: [],
	startedOn: "2026-06-10",
	trialEndsOn: null,
	cancelOn: null,
	eligibility: [],
	agreements: [],
	usage: [],
	credits: [],
	...extra,
});
const period = billingPeriodOf("2026-12-01");

test("日割りしない: 契約・無料期間の終わり・解約の月", () => {
	const isCharged = (extra: Partial<StoreBillingInput>) => storeMonthOf(input("s", extra), period).isCharged;
	assert.deepEqual([isCharged({ startedOn: "2026-12-01" }), isCharged({ startedOn: "2026-12-02" })], [true, false]);
	assert.deepEqual([isCharged({ trialEndsOn: "2026-12-01" }), isCharged({ trialEndsOn: "2026-12-10" })], [true, false]);
	assert.deepEqual([isCharged({ cancelOn: "2026-12-10" }), isCharged({ cancelOn: "2026-12-01" })], [true, false]);
	// 無料期間でも、使った分は払う
	const free = draftInvoice(
		[input("s", { startedOn: "2026-12-20", usage: [{ item: "call", quantity: 4 }] })],
		period,
		"JPY",
		taxRates,
	);
	assert.deepEqual([free.subtotalMinor, free.totalMinor], [6, 6]);
});

test("店ごとの条件は、期間が月に重なるときだけ。終わりの日は含まない", () => {
	const agreement = {
		appliesTo: "base",
		label: "導入",
		amountMinor: -100,
		effectiveFrom: "2026-06-10",
		effectiveTo: "2026-12-01",
	};
	const count = (extra: object) =>
		storeMonthOf(input("s", { agreements: [{ ...agreement, ...extra }] }), period).agreements.length;
	assert.deepEqual(
		[
			count({}),
			count({ effectiveTo: "2026-12-02" }),
			count({ effectiveFrom: "2027-01-01", effectiveTo: "2027-02-01" }),
		],
		[0, 1, 0],
	);
});

test("請求書: 税は税率ごとに 1 回だけ切り捨てる。0 円の月は請求しない", () => {
	// 1 店 5 円の使用 × 3 店。行ごとに丸めると税は 0 円になるが、請求書では 15 円 × 10% = 1 円
	const small = ["a", "b", "c"].map((id) =>
		input(id, {
			startedOn: "2027-01-01",
			usage: [
				{ item: "call", quantity: 2 },
				{ item: "call", quantity: 2 },
			],
		}),
	);
	const invoice = draftInvoice(small, period, "JPY", taxRates);
	assert.deepEqual([invoice.subtotalMinor, invoice.taxMinor, invoice.totalMinor], [18, 1, 19]);
	assert.deepEqual(
		invoice.lines.map((line) => [line.storeId, line.quantity, line.unitMilli, line.sortOrder]),
		[
			["a", 4, 1500, 0],
			["b", 4, 1500, 1],
			["c", 4, 1500, 2],
		],
	);
	const food = planFromRow({
		...row,
		usage_rates: [{ item: "call", name: "食品", unit_milli: 99_000, tax_category: "food" }],
	});
	const mixed = draftInvoice(
		[input("a", { plan: food, usage: [{ item: "call", quantity: 1 }] })],
		period,
		"JPY",
		taxRates,
	);
	assert.deepEqual(mixed.taxes, [
		{ rateBp: 1000, taxableMinor: 1000, taxMinor: 100 },
		{ rateBp: 800, taxableMinor: 99, taxMinor: 7 },
	]);
	const free = draftInvoice([input("a", { startedOn: "2027-01-01" })], period, "JPY", taxRates);
	assert.deepEqual([free.isBillable, free.totalMinor], [false, 0]);
	assert.throws(() => draftInvoice([input("a")], period, "USD", taxRates), /CURRENCY_MISMATCH/);
});

test("使った分を翌月に請求するとき、税率は使った月のもの", () => {
	const food = planFromRow({
		...row,
		usage_rates: [{ item: "call", name: "食品", unit_milli: 100_000, tax_category: "food" }],
	});
	const april = billingPeriodOf("2027-04-01");
	const stores = [input("a", { plan: food, usage: [{ item: "call", quantity: 1 }] })];
	const invoice = draftInvoice(stores, april, "JPY", taxRates, "2027-03-31");
	assert.deepEqual(
		invoice.lines.map((line) => [line.item, line.taxRateBp]),
		[
			["base", 1000],
			["call", 800],
		],
	);
});

test("明細に配った税額の和は、税率ごとに 1 回丸めた税額と一致する", () => {
	let seed = 11;
	const random = (max: number) => (seed = (seed * 48271) % 2147483647) % max;
	for (let i = 0; i < 2000; i++) {
		const lines = Array.from({ length: 1 + random(8) }, () => ({
			amountMinor: random(3000) - 900,
			taxRateBp: [1000, 800, 100][random(3)]!,
		}));
		const total = allocateTax(lines).reduce((sum, tax) => sum + tax, 0);
		assert.equal(
			total,
			taxesOf(lines).reduce((sum, tax) => sum + tax.taxMinor, 0),
		);
	}
});

test("税率は、その月の最後の日のもの。無い税率で 0% にしない", () => {
	assert.deepEqual([taxRateAt(taxRates, "food", "2027-03-31"), taxRateAt(taxRates, "food", "2027-04-01")], [800, 100]);
	assert.throws(() => taxRateAt(taxRates, "food", "2019-09-30"), /TAX_RATE_MISSING/);
});

test("どう重ねても、守る行は減らず、どの行も 0 を下回らず、合計は明細の和になる", () => {
	let seed = 7;
	const random = (max: number) => (seed = (seed * 48271) % 2147483647) % max;
	for (let i = 0; i < 3000; i++) {
		const facts = month({
			enabledItems: random(2) ? ["extra"] : [],
			metRules: ["listed", "linked"].filter(() => random(2)),
			usage: { call: random(50) },
			visitCreditMinor: random(1500) - 200,
			adjustmentMinor: random(1500) - 200,
			agreements: Array.from({ length: random(3) }, () => ({
				appliesTo: random(2) ? "base" : "extra",
				label: "x",
				amountMinor: random(1500) - 1200,
			})),
		});
		const bill = billStore(plan, facts);
		const total = (item: string) =>
			bill.lines.filter((line) => line.item === item).reduce((sum, line) => sum + line.amountMinor, 0);
		assert.ok(total("base") >= 0 && total("call") >= 0 && total("extra") >= (facts.enabledItems.length ? 703 : 0));
		assert.equal(bill.subtotalMinor, total("base") + total("call") + total("extra"));
		assert.ok(bill.lines.every((line) => Number.isInteger(line.amountMinor) && !Object.is(line.amountMinor, -0)));
	}
});

test("料金表: 守る行を減らす割引・知らない条件・小数の金額は、読む時点で止める", () => {
	const broken = (extra: object) => () => planFromRow({ ...row, ...extra });
	const rule = (extra: object) => broken({ discount_rules: [{ ...row.discount_rules[0], ...extra }] });
	assert.throws(rule({ applies_to: "extra" }), PlanError);
	assert.throws(rule({ applies_to: "nothing" }), PlanError);
	assert.throws(rule({ amount_minor: 0.5 }), PlanError);
	assert.throws(rule({ amount_minor: -1 }), PlanError);
	assert.throws(rule({ params: {} }), PlanError);
	// 条件の無い・知らない条件の割引は、いつまでも満たされないまま残る
	for (const checks of [
		undefined,
		[],
		[{ check: "smile", min: 1 }],
		[{ check: "photos" }],
		[{ check: "pos_days", min_bp: 1 }],
	]) {
		assert.throws(rule({ params: { kind: "eligibility", grace_days: 30, checks } }), PlanError);
	}
	assert.throws(broken({ discount_rules: [row.discount_rules[2]] }), PlanError);
	assert.throws(broken({ usage_rates: [row.usage_rates[0], row.usage_rates[0]] }), PlanError);
	assert.throws(broken({ recurring_items: null }), PlanError);
	// seed が無いときは空の料金表で、何も請求しない
	const empty = planFromRow({ currency: "JPY", recurring_items: [], usage_rates: [], discount_rules: [] });
	assert.equal(billStore(empty, month()).subtotalMinor, 0);
});

test("DB の種類と同じ", () => {
	const dir = join(__dirname, "../../../infra/supabase/migrations");
	const sql = readFileSync(join(dir, "20261224T0300_create_payments_schema.sql"), "utf8").replace(/\s+/g, " ");
	assert.ok(sql.includes("kind IN ('visit_credit', 'adjustment', 'reversal')"));
	assert.ok(sql.includes("category IN ('standard', 'food')"));
	assert.ok(sql.includes("total_minor = subtotal_minor + tax_minor AND subtotal_minor >= 0"));
});
