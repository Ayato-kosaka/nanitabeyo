/**
 * #2197 カードの決まりの «編集中» の形。画面だけが持つ値（元になる額の選び方）を足し、
 * 送るときに、いまの選び方で使わない値を落とす（見えない欄の古い額で請求しない）。
 */
import type { PolicyInput, ReservationPolicy } from "@shared/contracts/payments";
import type { CancelTier } from "@shared/domain/cancellationFee";
import { ANY_BOOKING, checkRule, POLICY_DEFAULTS, type RuleProblem } from "@shared/domain/paymentPolicy";

/** auto: コースの代金か、お一人の平均 / amount: 店が決めた額 */
export type FeeBase = "auto" | "amount";
export type PolicyDraft = PolicyInput & { base: FeeBase };

export function draftOf(policy: ReservationPolicy): PolicyDraft {
	const { id: _id, policyKey: _key, version: _version, publishedMs: _publishedMs, ...input } = policy;
	return { ...input, base: policy.amountMinor === null ? "auto" : "amount" };
}
/** はじめの値。率だけを入れ、金額と «考え方» は店に書いてもらう */
export function templateOf(target: "course" | "seat", name: string): PolicyDraft {
	const { tiers, noShowRateBp } = POLICY_DEFAULTS[target];
	return {
		name,
		kind: "card_guarantee",
		conditions: { ...ANY_BOOKING, target, courseIds: [], daysOfWeek: [] },
		amountMinor: null,
		amountPer: "person",
		tiers: tiers.map((tier) => ({ ...tier })),
		noShowRateBp,
		averageSpendMinor: null,
		basisNote: null,
		autoChargeAfterHours: null,
		base: "auto",
	};
}

type Uses = Pick<PolicyDraft, "kind" | "base" | "conditions">;
/** «決まった額» の欄を出すか */
export const usesAmount = ({ kind, base, conditions }: Uses): boolean =>
	kind === "deposit" ||
	(kind === "prepay" && (conditions.target !== "course" || base === "amount")) ||
	(kind === "card_guarantee" && base === "amount");
/** «お一人の平均» の欄を出すか */
export const usesAverage = ({ kind, base, conditions }: Uses): boolean =>
	kind === "card_guarantee" && base === "auto" && conditions.target !== "course";
/** 元になる額を選べるか（一部前払いと、コースの無い前払いは «決まった額» しか無い） */
export const canChooseBase = ({ kind, conditions }: Uses): boolean =>
	kind === "card_guarantee" || (kind === "prepay" && conditions.target === "course");

export function toInput({ base, ...draft }: PolicyDraft): PolicyInput {
	const uses = { ...draft, base };
	const isNone = draft.kind === "none";
	return {
		...draft,
		name: draft.name.trim(),
		conditions: {
			...draft.conditions,
			courseIds: draft.conditions.target === "course" ? draft.conditions.courseIds : [],
		},
		amountMinor: usesAmount(uses) ? draft.amountMinor : null,
		averageSpendMinor: usesAverage(uses) ? draft.averageSpendMinor : null,
		tiers: isNone ? [] : draft.tiers,
		noShowRateBp: isNone ? 0 : draft.noShowRateBp,
		basisNote: draft.basisNote?.trim() || null,
		// 前払いは、もう受け取っている。あとから請求するのは «預かり» だけ
		autoChargeAfterHours: draft.kind === "card_guarantee" ? draft.autoChargeAfterHours : null,
	};
}

export type DraftProblem = RuleProblem | "name_required";
export type DraftField = "name" | "party" | "amount" | "average" | "tiers" | "basis";
export const FIELD_OF: Readonly<Record<DraftProblem, DraftField>> = {
	name_required: "name",
	party_range: "party",
	amount_required: "amount",
	course_or_amount_required: "amount",
	average_required: "average",
	rate_out_of_range: "tiers",
	before_out_of_range: "tiers",
	minute_out_of_range: "tiers",
	duplicate_tier: "tiers",
	rate_goes_down: "tiers",
	no_show_lower_than_tier: "tiers",
	basis_required: "basis",
};
export function problemsOf(draft: PolicyDraft): DraftProblem[] {
	const input = toInput(draft);
	const problems = new Set<DraftProblem>(checkRule(input, input.conditions));
	if (!input.name) problems.add("name_required");
	// «決まった額» を選んだのに空のまま送ると、黙って «コースの代金» の決まりになる
	if (usesAmount(draft) && !draft.amountMinor) {
		problems.delete("average_required");
		problems.delete("course_or_amount_required");
		problems.add("amount_required");
	}
	return [...problems];
}

/** 段の «いつから» を 1 つの選択で選ぶための字。day:1 / hour:3 */
export const tierKeyOf = ({ unit, before }: CancelTier): string => `${unit}:${before}`;
export function withTierKey(tier: CancelTier, key: string): CancelTier {
	const [unit, before] = key.split(":");
	const isDay = unit === "day";
	return {
		unit: isDay ? "day" : "hour",
		before: Number(before),
		rateBp: tier.rateBp,
		minute: isDay ? tier.minute : null,
	};
}
/** 足すときの次の段。いちばん早い段の、さらに前から */
export function nextTier(tiers: readonly CancelTier[]): CancelTier {
	const days = tiers.filter((tier) => tier.unit === "day").map((tier) => tier.before);
	const before = days.length === 0 ? 0 : Math.max(...days) + 1;
	const lowest = Math.min(10_000, ...tiers.map((tier) => tier.rateBp));
	return { unit: "day", before, rateBp: tiers.length === 0 ? 5_000 : Math.max(1_000, lowest - 2_000) };
}
