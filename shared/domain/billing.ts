/**
 * #2197 店が払う利用料の計算（正本）。
 *
 * 【設計】
 * - 金額・単価・割引・税率はすべて引数で受け取る（`payments.plan_versions`・`tax_rates`）。コードに数字を書かない。
 * - 割引を引く順: 毎月の行 → 条件の割引 → 店ごとの条件 → 来店の還元 → 手の調整。どの行も 0 を下回らない。
 * - `isProtected` の行（仕入れのある追加）と使った分は、割引・還元で減らない。
 * - 日割りをしない。契約や無料期間の終わりが月の途中なら、毎月の行は次の月の 1 日から。解約した月は 1 か月分。
 * - 税は請求書 1 枚につき、税率ごとに 1 回だけ端数を切り捨てる。行ごとに丸めると、合計が法律の決まりとずれる。
 */
import { checkFromRow, type EligibilityCheck } from "./eligibility";
import { mulDiv } from "./money";
import { addDays } from "./serviceDate";
import type { VisitRules } from "./visitCredit";

export type TaxCategory = "standard" | "food";
export type RecurringItem = {
	item: string;
	name: string;
	amountMinor: number;
	/** 選んだ店だけの行（`subscriptions.enabled_items`） */
	isOptional: boolean;
	/** 割引・還元で減らさない行 */
	isProtected: boolean;
	taxCategory: TaxCategory;
};
export type UsageRate = { item: string; name: string; unitMilli: number; taxCategory: TaxCategory };
export type DiscountRule = { rule: string; name: string; appliesTo: string; amountMinor: number } & (
	| {
			/** 条件を満たした月に、決まった額を引く */
			kind: "eligibility";
			/** 満たさなくなってから、割引を続ける日数 */
			graceDays: number;
			/** 全部を満たした日が «満たした日»。判定は shared/domain/eligibility.ts */
			checks: readonly EligibilityCheck[];
	  }
	| {
			/** 来店 1 組ごとに amountMinor を引く。額は `credit_ledger` に記録されたものを使う */
			kind: "visit_credit";
			/** 引ける上限（割引後の行に対する率） */
			capBp: number;
			/** linkedRule を満たしていない店の上限 */
			unlinkedCapBp: number;
			linkedRule: string | null;
			/** これを満たしている月だけ引く */
			requiresRule: string | null;
			/** どの来店を数えるか */
			visits: VisitRules;
	  }
);
export type PlanVersion = {
	currency: string;
	recurringItems: readonly RecurringItem[];
	usageRates: readonly UsageRate[];
	discountRules: readonly DiscountRule[];
};

// ---- 1 か月 ----

/** 請求の 1 か月。end はその日を含まない */
export type BillingPeriod = { start: string; end: string };
export function billingPeriodOf(date: string): BillingPeriod {
	const start = `${date.slice(0, 7)}-01`;
	return { start, end: `${addDays(start, 31).slice(0, 7)}-01` };
}

/** 請求を確定する日。それまでは毎日作り直し、来店の還元（毎月 4 日に確定）を取り込む */
export const INVOICE_ISSUE_DAY = 5;
/** 断られた引き落としを試し直す、確定からの日数 */
export const PAYMENT_RETRY_DAYS: readonly number[] = [3, 7, 14];
/** 支払いの期限。過ぎると «支払いの遅れ» として扱う */
export const PAYMENT_DUE_DAYS = 14;
/** 確定から days 日たった請求で、済んでいるはずの引き落としの回数（確定した日の 1 回を含む） */
export const expectedAttempts = (days: number): number => 1 + PAYMENT_RETRY_DAYS.filter((day) => day <= days).length;

// ---- 割引の条件 ----

/** 毎日の判定（`payments.eligibility_snapshots`）。記録の無い日と isExcused の日は、満たさなかった日に数えない */
export type EligibilityDay = { date: string; rule: string; isMet: boolean; isExcused: boolean };
export type RuleState = {
	/** この月に割り引くか */
	isMet: boolean;
	/** 最後に満たしてから、満たさなかった日の数。一度も満たしていなければ null */
	unmetDays: number | null;
	/** あと何日で割引が外れるか。満たしている間は猶予の日数のまま */
	graceDaysLeft: number;
};
/**
 * «満たした月から割り引き、外れて graceDays 日までは続け、その翌日の属する月から消える»。
 * これは «月の最後に猶予の中にいるか» と同じになる。
 * days は、月の終わりから見て graceDays ぶんより前（数えない日が続いてもよいよう 100 日ほど）から渡す。
 */
export function ruleStateOf(
	days: readonly EligibilityDay[],
	rule: string,
	graceDays: number,
	period: BillingPeriod,
): RuleState {
	let unmetDays: number | null = null;
	const seen = days.filter((day) => day.rule === rule && day.date < period.end);
	for (const day of seen.sort((a, b) => (a.date < b.date ? -1 : 1))) {
		if (day.isMet) unmetDays = 0;
		else if (!day.isExcused && unmetDays !== null) unmetDays += 1;
	}
	if (unmetDays === null) return { isMet: false, unmetDays, graceDaysLeft: 0 };
	return { isMet: unmetDays <= graceDays, unmetDays, graceDaysLeft: Math.max(0, graceDays - unmetDays) };
}

/** «営業日の 80% 以上» のような条件を、毎日の判定に直すときに使う。数えられる日が無ければ満たさない */
export function isRatioMet(days: readonly { isMet: boolean; isExcused: boolean }[], minBp: number): boolean {
	const counted = days.filter((day) => day.isMet || !day.isExcused);
	return counted.length > 0 && counted.filter((day) => day.isMet).length * 10_000 >= counted.length * minBp;
}

// ---- 1 店・1 か月 ----

/** 店ごとの条件（`payments.price_agreements`）。amountMinor は明細に出る額のままで、引くなら負 */
export type PriceAgreement = {
	appliesTo: string;
	label: string;
	amountMinor: number;
	effectiveFrom: string;
	/** この日を含まない */
	effectiveTo: string;
};
export type CreditEntry = { kind: "visit_credit" | "adjustment" | "reversal"; amountMinor: number };

/** 条件の判定まで済んだ 1 か月。料金の見積もり（«組数のつまみ»）も、これを仮の数で作って同じ計算に通す */
export type StoreMonth = {
	/** 毎月の行を請求する月か */
	isCharged: boolean;
	enabledItems: readonly string[];
	metRules: readonly string[];
	/** 品目 → 使った量 */
	usage: Readonly<Record<string, number>>;
	/** 来店の還元の合計（取り消しを引いた後）。正の数が «引く額» */
	visitCreditMinor: number;
	/** 手の調整。正の数が «引く額» */
	adjustmentMinor: number;
	agreements: readonly Pick<PriceAgreement, "appliesTo" | "label" | "amountMinor">[];
};

export type BillLine = {
	item: string;
	/** 割引の行なら、その規則。毎月の行・使った分は null */
	rule: string | null;
	name: string;
	quantity: number;
	/** 1/1000 最小単位。従量の行だけ */
	unitMilli: number | null;
	amountMinor: number;
	taxCategory: TaxCategory;
};
export type StoreBill = {
	lines: BillLine[];
	subtotalMinor: number;
	/** 来店の還元。画面の «あと何組で 0 円» に使う */
	visitCredit: { earnedMinor: number; capMinor: number; usedMinor: number } | null;
	/** 引く先が無くて残った調整。次の月へ送るかは人が決める */
	unusedAdjustmentMinor: number;
	/** 単価の無い使用量。黙って 0 円にせず、請求を出す前に止める */
	unpricedItems: string[];
};

export function billStore(plan: PlanVersion, month: StoreMonth): StoreBill {
	const lines: BillLine[] = [];
	const items = plan.recurringItems.filter(
		(item) => month.isCharged && (!item.isOptional || month.enabledItems.includes(item.item)),
	);
	const left = new Map(items.map((item) => [item.item, item.amountMinor]));
	const add = (item: RecurringItem, rule: string | null, name: string, amountMinor: number) => {
		if (amountMinor === 0 && rule !== null) return;
		if (rule !== null) left.set(item.item, left.get(item.item)! + amountMinor);
		const { taxCategory } = item;
		lines.push({ item: item.item, rule, name, quantity: 1, unitMilli: null, amountMinor, taxCategory });
	};
	/** 行の残りまでだけ引く。引いた額を返す */
	const take = (item: RecurringItem, rule: string, name: string, wanted: number): number => {
		const used = item.isProtected ? 0 : Math.max(0, Math.min(wanted, left.get(item.item)!));
		add(item, rule, name, -used);
		return used;
	};

	let visitCredit: StoreBill["visitCredit"] = null;
	for (const item of items) {
		add(item, null, item.name, item.amountMinor);
		const rules = plan.discountRules.filter((rule) => rule.appliesTo === item.item);
		for (const rule of rules) {
			if (rule.kind === "eligibility" && month.metRules.includes(rule.rule)) {
				take(item, rule.rule, rule.name, rule.amountMinor);
			}
		}
		// 同じ行に条件がいくつも重なったら、店に得な 1 つだけ
		const agreement = month.agreements
			.filter((entry) => entry.appliesTo === item.item)
			.reduce<
				StoreMonth["agreements"][number] | null
			>((best, entry) => (best === null || entry.amountMinor < best.amountMinor ? entry : best), null);
		if (agreement && agreement.amountMinor > 0) add(item, "agreement", agreement.label, agreement.amountMinor);
		else if (agreement) take(item, "agreement", agreement.label, -agreement.amountMinor);

		for (const rule of rules) {
			if (rule.kind !== "visit_credit" || item.isProtected) continue;
			const earnedMinor = month.visitCreditMinor;
			// 前の月に引いた分の取り消しが今月の還元より多ければ、差を足す
			if (earnedMinor < 0) add(item, rule.rule, rule.name, -earnedMinor);
			if (rule.requiresRule !== null && !month.metRules.includes(rule.requiresRule)) continue;
			const isLinked = rule.linkedRule === null || month.metRules.includes(rule.linkedRule);
			const capMinor = mulDiv([left.get(item.item)!, isLinked ? rule.capBp : rule.unlinkedCapBp], 10_000);
			const usedMinor = earnedMinor > 0 ? take(item, rule.rule, rule.name, Math.min(earnedMinor, capMinor)) : 0;
			visitCredit = { earnedMinor, capMinor, usedMinor };
		}
	}

	const unpricedItems: string[] = [];
	const usageLines: BillLine[] = [];
	for (const [item, quantity] of Object.entries(month.usage)) {
		if (quantity <= 0) continue;
		const rate = plan.usageRates.find((entry) => entry.item === item);
		if (!rate) {
			unpricedItems.push(item);
			continue;
		}
		const { name, unitMilli, taxCategory } = rate;
		const amountMinor = mulDiv([quantity, unitMilli], 1000);
		usageLines.push({ item, rule: null, name, quantity, unitMilli, amountMinor, taxCategory });
	}

	let adjustment = month.adjustmentMinor;
	const adjustable = items.filter((item) => !item.isProtected);
	if (adjustment < 0) {
		const { item, taxCategory } = adjustable[0] ?? { item: "adjustment", taxCategory: "standard" as const };
		const line = { item, rule: "adjustment", name: "adjustment", quantity: 1, unitMilli: null, taxCategory };
		lines.push({ ...line, amountMinor: -adjustment });
		adjustment = 0;
	}
	for (const item of adjustable) {
		if (adjustment > 0) adjustment -= take(item, "adjustment", "adjustment", adjustment);
	}
	for (const line of [...usageLines]) {
		if (adjustment <= 0) break;
		const used = Math.min(adjustment, line.amountMinor);
		if (used === 0) continue;
		adjustment -= used;
		usageLines.push({
			...line,
			rule: "adjustment",
			name: "adjustment",
			quantity: 1,
			unitMilli: null,
			amountMinor: -used,
		});
	}
	lines.push(...usageLines);
	return {
		lines,
		subtotalMinor: lines.reduce((sum, line) => sum + line.amountMinor, 0),
		visitCredit,
		unusedAdjustmentMinor: adjustment,
		unpricedItems,
	};
}

/**
 * 確定した後で、来店の 1 組が取り消された。次の月に足す額（`reversal` の行）は、実際に引いた額の差だけ。
 * 上限で切られていた分まで取り返すと、店が受け取っていない額を請求してしまう。
 */
export const reversalAmount = (month: { earnedMinor: number; capMinor: number }, cancelledMinor: number): number =>
	Math.min(month.earnedMinor, month.capMinor) -
	Math.min(Math.max(0, month.earnedMinor - cancelledMinor), month.capMinor);

// ---- DB の行から 1 か月を作る ----

export type StoreBillingInput = {
	storeId: string;
	subscriptionId: string | null;
	plan: PlanVersion;
	enabledItems: readonly string[];
	/** 契約の始まり・無料期間の終わり（最初に払う日）・解約の日。店の暦日 */
	startedOn: string;
	trialEndsOn: string | null;
	cancelOn: string | null;
	eligibility: readonly EligibilityDay[];
	agreements: readonly PriceAgreement[];
	/** この月の使用量。品目ごとに足す前の行でも、足した後でもよい */
	usage: readonly { item: string; quantity: number }[];
	/** この月の `credit_ledger` */
	credits: readonly CreditEntry[];
};
export function storeMonthOf(input: StoreBillingInput, period: BillingPeriod): StoreMonth {
	const billFrom =
		input.trialEndsOn !== null && input.trialEndsOn > input.startedOn ? input.trialEndsOn : input.startedOn;
	const usage: Record<string, number> = {};
	for (const { item, quantity } of input.usage) usage[item] = (usage[item] ?? 0) + quantity;
	const sum = (isCounted: (entry: CreditEntry) => boolean) =>
		input.credits.filter(isCounted).reduce((total, entry) => total + entry.amountMinor, 0);
	return {
		isCharged: billFrom <= period.start && (input.cancelOn === null || input.cancelOn > period.start),
		enabledItems: input.enabledItems,
		metRules: input.plan.discountRules
			.filter(
				(rule) =>
					rule.kind === "eligibility" && ruleStateOf(input.eligibility, rule.rule, rule.graceDays, period).isMet,
			)
			.map((rule) => rule.rule),
		usage,
		visitCreditMinor: sum((entry) => entry.kind !== "adjustment"),
		adjustmentMinor: sum((entry) => entry.kind === "adjustment"),
		agreements: input.agreements.filter(
			(entry) => entry.effectiveFrom < period.end && period.start < entry.effectiveTo,
		),
	};
}

// ---- 請求書 ----

/** `payments.tax_rates` の 1 国ぶん */
export type TaxRate = { category: TaxCategory; validFrom: string; rateBp: number };
export function taxRateAt(rates: readonly TaxRate[], category: TaxCategory, date: string): number {
	const found = rates
		.filter((rate) => rate.category === category && rate.validFrom <= date)
		.reduce<TaxRate | null>((last, rate) => (last === null || rate.validFrom > last.validFrom ? rate : last), null);
	// 税率が無いまま 0% で請求書を出さない
	if (!found) throw new Error(`TAX_RATE_MISSING: ${category} ${date}`);
	return found.rateBp;
}

export type InvoiceLine = BillLine & {
	storeId: string;
	subscriptionId: string | null;
	taxRateBp: number;
	sortOrder: number;
};
export type InvoiceDraft = {
	period: BillingPeriod;
	currency: string;
	lines: InvoiceLine[];
	stores: { storeId: string; bill: StoreBill }[];
	taxes: { rateBp: number; taxableMinor: number; taxMinor: number }[];
	subtotalMinor: number;
	taxMinor: number;
	totalMinor: number;
	/** 0 円の月は請求しない */
	isBillable: boolean;
};
/**
 * 事業者の 1 か月 1 枚の請求書。税率は、提供し終えた日のもの。
 * 毎月の行はこの月の最後の日。使った分を翌月に請求するときは、使った月の最後の日を usageLastDay で渡す
 * （税率の変わり目をまたいでも、使った月の税率で請求する）。
 */
export function draftInvoice(
	stores: readonly StoreBillingInput[],
	period: BillingPeriod,
	currency: string,
	taxRates: readonly TaxRate[],
	usageLastDay = addDays(period.end, -1),
): InvoiceDraft {
	const lastDay = addDays(period.end, -1);
	const bills = stores.map((store) => {
		if (store.plan.currency !== currency) throw new Error(`CURRENCY_MISMATCH: ${store.storeId}`);
		return { store, bill: billStore(store.plan, storeMonthOf(store, period)) };
	});
	const lines = bills
		.flatMap(({ store, bill }) =>
			bill.lines.map((line) => ({
				...line,
				storeId: store.storeId,
				subscriptionId: store.subscriptionId,
				taxRateBp: taxRateAt(
					taxRates,
					line.taxCategory,
					store.plan.usageRates.some((rate) => rate.item === line.item) ? usageLastDay : lastDay,
				),
			})),
		)
		.map((line, index) => ({ ...line, sortOrder: index }));
	const taxes = taxesOf(lines);
	const subtotalMinor = lines.reduce((sum, line) => sum + line.amountMinor, 0);
	const taxMinor = taxes.reduce((sum, tax) => sum + tax.taxMinor, 0);
	const totalMinor = subtotalMinor + taxMinor;
	return {
		period,
		currency,
		lines,
		stores: bills.map(({ store, bill }) => ({ storeId: store.storeId, bill })),
		taxes,
		subtotalMinor,
		taxMinor,
		totalMinor,
		isBillable: totalMinor > 0,
	};
}

/** 税率ごとに 1 回だけ丸めた税額を、明細の行へ配る。全行の和は、税率ごとの税額と必ず一致する */
export function allocateTax(lines: readonly { amountMinor: number; taxRateBp: number }[]): number[] {
	const running = new Map<number, { amount: number; tax: number }>();
	return lines.map(({ amountMinor, taxRateBp }) => {
		const before = running.get(taxRateBp) ?? { amount: 0, tax: 0 };
		const amount = before.amount + amountMinor;
		const tax = mulDiv([amount, taxRateBp], 10_000);
		running.set(taxRateBp, { amount, tax });
		return tax - before.tax;
	});
}

/** 税率ごとの対価と税額。適格請求書に要る記載で、確定した明細からも同じ答えになる */
export function taxesOf(
	lines: readonly { amountMinor: number; taxRateBp: number }[],
): { rateBp: number; taxableMinor: number; taxMinor: number }[] {
	const taxable = new Map<number, number>();
	for (const line of lines) taxable.set(line.taxRateBp, (taxable.get(line.taxRateBp) ?? 0) + line.amountMinor);
	return [...taxable]
		.sort(([a], [b]) => b - a)
		.map(([rateBp, taxableMinor]) => ({ rateBp, taxableMinor, taxMinor: mulDiv([taxableMinor, rateBp], 10_000) }));
}

// ---- 料金表の行（plan_versions の JSON） ----

export class PlanError extends Error {}
/** 形の合わない・守るべき行を減らす料金表は、読む時点で止める。黙って 0 円にすると請求が出てから気づく */
export function planFromRow(row: {
	currency: string;
	recurring_items: unknown;
	usage_rates: unknown;
	discount_rules: unknown;
}): PlanVersion {
	const list = (value: unknown, name: string): Record<string, unknown>[] => {
		if (!Array.isArray(value)) throw new PlanError(name);
		return value as Record<string, unknown>[];
	};
	const text = (value: unknown, name: string): string => {
		if (typeof value !== "string" || value === "") throw new PlanError(name);
		return value;
	};
	const count = (value: unknown, name: string, max = Number.MAX_SAFE_INTEGER): number => {
		if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max)
			throw new PlanError(name);
		return value;
	};
	const tax = (value: unknown): TaxCategory => {
		if (value === undefined || value === "standard") return "standard";
		if (value === "food") return "food";
		throw new PlanError("tax_category");
	};
	const reviewOf = (value: unknown): VisitRules["review"] => {
		if (value === undefined || value === null) return null;
		const entry = value as Record<string, unknown>;
		return {
			newAccountDays: count(entry.new_account_days, "new_account_days", 366),
			newAccountShareBp: count(entry.new_account_share_bp, "new_account_share_bp", 10_000),
			newAccountMin: Math.max(1, count(entry.new_account_min, "new_account_min", 1000)),
			rapidMinutes: count(entry.rapid_minutes, "rapid_minutes", 1440),
			rapidCount: Math.max(2, count(entry.rapid_count, "rapid_count", 1000)),
		};
	};
	const recurringItems = list(row.recurring_items, "recurring_items").map((entry) => ({
		item: text(entry.item, "item"),
		name: text(entry.name, "name"),
		amountMinor: count(entry.amount_minor, "amount_minor"),
		isOptional: entry.is_optional === true,
		isProtected: entry.is_protected === true,
		taxCategory: tax(entry.tax_category),
	}));
	const usageRates = list(row.usage_rates, "usage_rates").map((entry) => ({
		item: text(entry.item, "item"),
		name: text(entry.name, "name"),
		unitMilli: count(entry.unit_milli, "unit_milli"),
		taxCategory: tax(entry.tax_category),
	}));
	const discountRules = list(row.discount_rules, "discount_rules").map((entry): DiscountRule => {
		const params = (entry.params ?? {}) as Record<string, unknown>;
		const base = {
			rule: text(entry.rule, "rule"),
			name: text(entry.name, "name"),
			appliesTo: text(entry.applies_to, "applies_to"),
			amountMinor: count(entry.amount_minor, "amount_minor"),
		};
		if (params.kind === "eligibility") {
			const checks = list(params.checks, "checks").map((entry) => {
				const check = checkFromRow(entry);
				if (!check) throw new PlanError("checks");
				return check;
			});
			// 条件の無い割引は、いつまでも満たされない。料金の版を作った時点で止める
			if (checks.length === 0) throw new PlanError("checks");
			return { ...base, kind: "eligibility", graceDays: count(params.grace_days, "grace_days", 366), checks };
		}
		if (params.kind !== "visit_credit") throw new PlanError("params.kind");
		const optional = (value: unknown, name: string) =>
			value === undefined || value === null ? null : text(value, name);
		return {
			...base,
			kind: "visit_credit",
			capBp: count(params.cap_bp, "cap_bp", 10_000),
			unlinkedCapBp: count(params.unlinked_cap_bp ?? params.cap_bp, "unlinked_cap_bp", 10_000),
			linkedRule: optional(params.linked_rule, "linked_rule"),
			requiresRule: optional(params.requires_rule, "requires_rule"),
			visits: {
				repeatDays: count(params.repeat_days ?? 0, "repeat_days", 3650),
				review: reviewOf(params.review),
			},
		};
	});
	for (const names of [
		recurringItems.map((i) => i.item),
		usageRates.map((i) => i.item),
		discountRules.map((r) => r.rule),
	]) {
		if (new Set(names).size !== names.length) throw new PlanError("duplicate");
	}
	const eligibility = new Set(discountRules.flatMap((rule) => (rule.kind === "eligibility" ? [rule.rule] : [])));
	for (const rule of discountRules) {
		const target = recurringItems.find((item) => item.item === rule.appliesTo);
		if (!target || target.isProtected) throw new PlanError(`applies_to: ${rule.rule}`);
		if (rule.kind !== "visit_credit") continue;
		for (const name of [rule.linkedRule, rule.requiresRule]) {
			if (name !== null && !eligibility.has(name)) throw new PlanError(`unknown rule: ${name}`);
		}
	}
	return { currency: row.currency, recurringItems, usageRates, discountRules };
}
