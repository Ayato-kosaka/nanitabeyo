/**
 * #2197 キャンセル料と、返す額の計算（正本）。
 *
 * 【設計】
 * - 使う規定は «予約した時の写し»（`payments.payments.terms_snapshot`）だけ。店が後で規定を変えても、
 *   前の客には前の規定で計算する。
 * - 「前日」は店の営業日で数える（深夜 1 時の来店は、前の日の営業）。段はすべて «この時刻から» の形に直してから
 *   比べるので、画面にも «◯月◯日 ◯時から ◯%» とそのまま出せる。
 * - 店の都合・サイトの都合・システムの取り消しは 0。請求するのは «客の取り消し» と «来なかった» だけ。
 * - 客が同意した上限額を、どの計算でも越えない。
 */
import { applyRate, isMoney, mulDiv } from "./money";
import { addDays, toInstant } from "./serviceDate";
import type { CancelledBy } from "./ledger/types";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const POLICY_KINDS = ["none", "card_guarantee", "deposit", "prepay"] as const;
export type PolicyKind = (typeof POLICY_KINDS)[number];

/**
 * 取り消しの段 1 つ。
 * - day: 来店の営業日の before 日前から。minute があれば、その日の «0 時からの分» から（前日の 18 時 = 1080）
 * - hour: 来店の before 時間前から
 */
export type CancelTier = { unit: "day" | "hour"; before: number; rateBp: number; minute?: number | null };

/** 店の規則（`payments.reservation_policies`）のうち、金額に効くもの */
export type CancellationPolicy = {
	kind: PolicyKind;
	/** 決まった額。null なら、コースの代金か平均の客単価から計算する */
	amountMinor: number | null;
	amountPer: "person" | "party";
	tiers: readonly CancelTier[];
	noShowRateBp: number;
	averageSpendMinor: number | null;
	basisNote: string | null;
};

export const FEE_BASES = ["course", "average", "amount"] as const;
/** 率を掛ける元の種類。コースの代金・平均の客単価・決まった額 */
export type FeeBase = (typeof FEE_BASES)[number];

/** 客が同意した条件の写し。`terms_snapshot` に入れる（見せた文・言語・同意した時刻は呼ぶ側が足す） */
export type CancellationTerms = {
	kind: PolicyKind;
	/** 元の額を何から取ったか。店が後で規則を変えても、控えには同意したときの言葉で出す */
	baseKind: FeeBase;
	tiers: readonly CancelTier[];
	noShowRateBp: number;
	/** 率を掛ける元の額（同意した人数ぶん） */
	baseMinor: number;
	basePer: "person" | "party";
	partySize: number;
	/** これを越えて請求しない */
	maxFeeMinor: number;
	currency: string;
};

/**
 * 予約した時に、規則から写しを作る。
 * 率を掛ける元は、決まった額 → コースの代金 → 平均の客単価 × 人数 の順。どれも無ければ請求できない（null）。
 */
export function buildTerms(
	policy: CancellationPolicy,
	booking: { partySize: number; courseTotalMinor: number | null; currency: string },
): CancellationTerms | null {
	if (policy.kind === "none") return null;
	const { partySize, courseTotalMinor, currency } = booking;
	const perParty = policy.amountPer === "party";
	const base = ((): { kind: FeeBase; minor: number; per: "person" | "party" } | null => {
		if (policy.amountMinor !== null) {
			return { kind: "amount", minor: policy.amountMinor * (perParty ? 1 : partySize), per: policy.amountPer };
		}
		if (courseTotalMinor !== null && courseTotalMinor > 0) {
			return { kind: "course", minor: courseTotalMinor, per: "person" };
		}
		if (policy.averageSpendMinor !== null) {
			return { kind: "average", minor: policy.averageSpendMinor * partySize, per: "person" };
		}
		return null;
	})();
	if (!base || !isMoney(base.minor)) return null;
	const highest = Math.max(policy.noShowRateBp, 0, ...policy.tiers.map((tier) => tier.rateBp));
	return {
		kind: policy.kind,
		baseKind: base.kind,
		tiers: policy.tiers,
		noShowRateBp: policy.noShowRateBp,
		baseMinor: base.minor,
		basePer: base.per,
		partySize,
		maxFeeMinor: applyRate(base.minor, highest),
		currency,
	};
}

/** 来店の日時と、店の日の数え方 */
export type VisitTime = { startMs: number; serviceDate: string; timeZone: string; dayEndHour: number };

/** 段が «いつから» 効くか。早い順 */
export function feeSchedule(
	terms: Pick<CancellationTerms, "tiers">,
	visit: VisitTime,
): { fromMs: number; tier: CancelTier }[] {
	return terms.tiers
		.map((tier) => ({ tier, fromMs: tierStartMs(tier, visit) }))
		.sort((a, b) => a.fromMs - b.fromMs || b.tier.rateBp - a.tier.rateBp);
}
function tierStartMs(tier: CancelTier, visit: VisitTime): number {
	if (tier.unit === "hour") return visit.startMs - tier.before * HOUR;
	// 時刻の指定が無ければ、営業日の変わり目から（29 時締めの店なら朝 5 時）
	const minute = tier.minute ?? (visit.dayEndHour - 24) * 60;
	return toInstant(addDays(visit.serviceDate, -tier.before), minute, visit.timeZone).getTime();
}

/** 何が起きたか。party_reduced: 人数が減った（当日の減員・一部だけ来た） */
export type CancelCause = { kind: "cancelled"; by: CancelledBy } | { kind: "no_show" };
export type FeeInput = {
	terms: CancellationTerms;
	visit: VisitTime;
	/** 取り消した時刻 */
	atMs: number;
	cause: CancelCause;
	/** 取り消した人数。省くと残っている全員 */
	cancelledCount?: number;
	/** いまの人数（前に減らしていれば、同意した人数より少ない）。省くと同意した人数 */
	partySize?: number;
	/** この予約でもう請求した額。合わせて上限を越えない */
	alreadyChargedMinor?: number;
	/** これより少ない請求はしない（決済会社の最低額） */
	minChargeMinor?: number;
};
export const FEE_REASONS = ["charged", "free_period", "not_guest_fault", "below_minimum", "no_basis"] as const;
export type FeeReason = (typeof FEE_REASONS)[number];
export type FeeQuote = {
	feeMinor: number;
	/** 0 円のときの理由。charged は請求がある */
	reason: FeeReason;
	rateBp: number;
	/** 率を掛けた元の額（取り消した人数ぶん） */
	baseMinor: number;
	/** 当てはまった段。来なかったときは null */
	tier: CancelTier | null;
	/** 同意した上限で止めた */
	isCapped: boolean;
	currency: string;
};

export function quoteFee(input: FeeInput): FeeQuote {
	const { terms, cause } = input;
	const party = input.partySize ?? terms.partySize;
	const count = Math.min(input.cancelledCount ?? party, party);
	const nothing = (reason: FeeReason, extra: Partial<FeeQuote> = {}): FeeQuote => ({
		feeMinor: 0,
		reason,
		rateBp: 0,
		baseMinor: 0,
		tier: null,
		isCapped: false,
		currency: terms.currency,
		...extra,
	});
	if (terms.kind === "none" || terms.baseMinor <= 0 || count <= 0) return nothing("no_basis");
	if (cause.kind === "cancelled" && cause.by !== "guest") return nothing("not_guest_fault");

	const reached = cause.kind === "no_show" ? [] : feeSchedule(terms, input.visit).filter((s) => s.fromMs <= input.atMs);
	const tier = reached.length > 0 ? reached[reached.length - 1].tier : null;
	const rateBp = cause.kind === "no_show" ? terms.noShowRateBp : (tier?.rateBp ?? 0);
	// 組でいくらの規則は、組ごと取り消したときだけ
	const isWholeParty = count === party;
	const baseMinor =
		terms.basePer === "party"
			? isWholeParty
				? terms.baseMinor
				: 0
			: mulDiv([terms.baseMinor, Math.min(count, terms.partySize)], terms.partySize);
	if (rateBp === 0 || baseMinor === 0) return nothing("free_period", { tier, baseMinor });

	const fee = applyRate(baseMinor, rateBp);
	const room = Math.max(0, terms.maxFeeMinor - (input.alreadyChargedMinor ?? 0));
	const feeMinor = Math.min(fee, room);
	const detail = { rateBp, baseMinor, tier, isCapped: feeMinor < fee };
	if (feeMinor === 0) return nothing("free_period", detail);
	if (feeMinor < (input.minChargeMinor ?? 0)) return nothing("below_minimum", detail);
	return { feeMinor, reason: "charged", currency: terms.currency, ...detail };
}

export type RefundQuote = {
	/** 客に返す額 */
	refundMinor: number;
	/** 受け取ったままにする額 */
	keptMinor: number;
	/** 受け取った額では足りない分。別に請求するか、店が免除する */
	uncollectedMinor: number;
	/** 画面に出す内訳。上から足し引きすると refundMinor − uncollectedMinor になる */
	lines: readonly { code: "captured" | "already_refunded" | "fee"; amountMinor: number }[];
};
/** 受け取った額からキャンセル料を引いて返す。返す額は 0 未満にも、受け取った額より多くもならない */
export function refundQuote(input: { capturedMinor: number; refundedMinor?: number; feeMinor: number }): RefundQuote {
	const refundedMinor = input.refundedMinor ?? 0;
	const { capturedMinor, feeMinor } = input;
	if (![capturedMinor, refundedMinor, feeMinor].every(isMoney) || refundedMinor > capturedMinor) {
		throw new Error("INVALID_AMOUNT");
	}
	const held = capturedMinor - refundedMinor;
	const keptMinor = Math.min(feeMinor, held);
	const lines: RefundQuote["lines"] = [
		{ code: "captured", amountMinor: capturedMinor },
		...(refundedMinor > 0 ? [{ code: "already_refunded" as const, amountMinor: -refundedMinor }] : []),
		...(feeMinor > 0 ? [{ code: "fee" as const, amountMinor: -feeMinor }] : []),
	];
	return { refundMinor: held - keptMinor, keptMinor, uncollectedMinor: feeMinor - keptMinor, lines };
}

export type CancelPreview = {
	fee: FeeQuote;
	refund: RefundQuote;
	/** 次に高くなる時刻と、そのときの額。«◯日 18 時を過ぎると ◯円» */
	next: { fromMs: number; feeMinor: number } | null;
};
/** «いま取り消すといくら» を押す前に見せる。確定の計算も同じ関数を通す */
export function previewCancel(
	input: Omit<FeeInput, "cause">,
	held: { capturedMinor: number; refundedMinor?: number },
): CancelPreview {
	const cause: CancelCause = { kind: "cancelled", by: "guest" };
	const fee = quoteFee({ ...input, cause });
	const next = feeSchedule(input.terms, input.visit)
		.filter((step) => step.fromMs > input.atMs)
		.map((step) => ({ fromMs: step.fromMs, feeMinor: quoteFee({ ...input, atMs: step.fromMs, cause }).feeMinor }))
		.find((step) => step.feeMinor > fee.feeMinor);
	return { fee, refund: refundQuote({ ...held, feeMinor: fee.feeMinor }), next: next ?? null };
}

/** 予約の変更で、同意した上限を越えるか。越えるなら、もう一度客の同意と本人確認が要る */
export const needsNewConsent = (agreed: CancellationTerms, changed: CancellationTerms | null): boolean =>
	changed !== null && (changed.currency !== agreed.currency || changed.maxFeeMinor > agreed.maxFeeMinor);

export const POLICY_PROBLEMS = [
	"rate_out_of_range",
	"before_out_of_range",
	"minute_out_of_range",
	"duplicate_tier",
	"rate_goes_down",
	"no_show_lower_than_tier",
	"amount_required",
	"basis_required",
] as const;
export type PolicyProblem = (typeof POLICY_PROBLEMS)[number];

/** 店が規則を公開する前の検査。空なら公開してよい */
export function checkPolicy(policy: CancellationPolicy): PolicyProblem[] {
	if (policy.kind === "none") return [];
	const problems = new Set<PolicyProblem>();
	const isRate = (value: number) => Number.isInteger(value) && value >= 0 && value <= 10_000;
	if (!isRate(policy.noShowRateBp)) problems.add("rate_out_of_range");
	for (const tier of policy.tiers) {
		if (!isRate(tier.rateBp)) problems.add("rate_out_of_range");
		if (!Number.isInteger(tier.before) || tier.before < 0 || tier.before > (tier.unit === "day" ? 365 : 8760)) {
			problems.add("before_out_of_range");
		}
		const { minute } = tier;
		if (minute !== undefined && minute !== null) {
			if (tier.unit === "hour" || !Number.isInteger(minute) || minute < 0 || minute > 36 * 60) {
				problems.add("minute_out_of_range");
			}
		}
	}
	// どの時刻の来店でも同じ順に並ぶ段どうしだけを比べる（夜 7 時の来店を仮に置く）
	const visit: VisitTime = {
		startMs: Date.UTC(2026, 0, 31, 19),
		serviceDate: "2026-01-31",
		timeZone: "UTC",
		dayEndHour: 29,
	};
	const schedule = feeSchedule(policy, visit);
	schedule.forEach((step, index) => {
		const previous = schedule[index - 1];
		if (!previous) return;
		if (previous.fromMs === step.fromMs) problems.add("duplicate_tier");
		// 来店に近づくほど安くなる規則は、書き間違い
		if (step.tier.rateBp < previous.tier.rateBp) problems.add("rate_goes_down");
	});
	if (policy.tiers.some((tier) => tier.rateBp > policy.noShowRateBp)) problems.add("no_show_lower_than_tier");
	const isCharging = policy.noShowRateBp > 0 || policy.tiers.some((tier) => tier.rateBp > 0);
	if (policy.kind === "deposit" && !policy.amountMinor) problems.add("amount_required");
	// 平均的な損害を越える請求は無効になりうる。金額の根拠を書いていない規則は公開させない
	if (isCharging && policy.kind === "card_guarantee" && !policy.basisNote?.trim()) problems.add("basis_required");
	return POLICY_PROBLEMS.filter((problem) => problems.has(problem));
}

// ---- 保存する形（terms_snapshot・cancel_tiers は snake_case の JSON） ----

export const tiersToJson = (tiers: readonly CancelTier[]) =>
	tiers.map(({ unit, before, rateBp, minute }) => ({
		unit,
		before,
		rate_bp: rateBp,
		...(minute === undefined || minute === null ? {} : { minute }),
	}));
/** 形が合わないときは null。直せない写しで請求しない */
export function tiersFromJson(value: unknown): CancelTier[] | null {
	if (!Array.isArray(value)) return null;
	const tiers: CancelTier[] = [];
	for (const item of value as unknown[]) {
		const { unit, before, rate_bp: rateBp, minute } = (item ?? {}) as Record<string, unknown>;
		if ((unit !== "day" && unit !== "hour") || typeof before !== "number" || typeof rateBp !== "number") return null;
		if (minute !== undefined && minute !== null && typeof minute !== "number") return null;
		tiers.push({ unit, before, rateBp, ...(typeof minute === "number" ? { minute } : {}) });
	}
	return tiers;
}
export const termsToJson = (terms: CancellationTerms) => ({
	kind: terms.kind,
	base_kind: terms.baseKind,
	tiers: tiersToJson(terms.tiers),
	no_show_rate_bp: terms.noShowRateBp,
	base_minor: terms.baseMinor,
	base_per: terms.basePer,
	party_size: terms.partySize,
	max_fee_minor: terms.maxFeeMinor,
	currency: terms.currency,
});
export function termsFromJson(value: unknown): CancellationTerms | null {
	if (typeof value !== "object" || value === null) return null;
	const row = value as Record<string, unknown>;
	const tiers = tiersFromJson(row.tiers);
	const kind = POLICY_KINDS.find((item) => item === row.kind);
	const baseKind = FEE_BASES.find((item) => item === row.base_kind);
	const { no_show_rate_bp: noShowRateBp, base_minor: baseMinor, max_fee_minor: maxFeeMinor } = row;
	const { party_size: partySize, currency, base_per: basePer } = row;
	if (!tiers || !kind || !baseKind || !isMoney(noShowRateBp) || !isMoney(baseMinor) || !isMoney(maxFeeMinor))
		return null;
	if (!isMoney(partySize) || partySize < 1 || typeof currency !== "string") return null;
	if (basePer !== "person" && basePer !== "party") return null;
	return { kind, baseKind, tiers, noShowRateBp, baseMinor, basePer, partySize, maxFeeMinor, currency };
}
