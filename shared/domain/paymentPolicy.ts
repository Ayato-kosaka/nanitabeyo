/**
 * #2197 店の «カードの決まり» の選び方・はじめの値・客に見せる文（正本）。
 *
 * 【設計】
 * - 金額の計算は cancellationFee.ts。ここは «どの決まりが当たるか» と «どう見せるか» だけを持つ。
 * - 店の設定の画面の見本・予約の画面・カードの画面・同意の控えが、すべて同じ関数の文を出す。
 *   店が文を自由に書けるようにすると、実際に請求する額と食い違う。
 * - 決まりは上から順に見て、最初に当たった 1 つだけを使う（足し合わせない）。
 */
import {
	checkPolicy,
	feeSchedule,
	POLICY_PROBLEMS,
	type CancellationPolicy,
	type CancellationTerms,
	type FeeBase,
	type CancelTier,
	type PolicyKind,
	type VisitTime,
} from "./cancellationFee";
import { applyRate } from "./money";
import { addDays, dayOfWeek, formatMinute, toServiceTime } from "./serviceDate";

export const POLICY_TARGETS = ["any", "course", "seat"] as const;
/** course: コースのある予約 / seat: 席だけの予約 */
export type PolicyTarget = (typeof POLICY_TARGETS)[number];
export type PolicyConditions = {
	target: PolicyTarget;
	/** target = course のとき。空ならどのコースでも */
	courseIds: readonly string[];
	minParty: number | null;
	maxParty: number | null;
	/** 0 = 日曜。空なら毎日 */
	daysOfWeek: readonly number[];
};
export const ANY_BOOKING: PolicyConditions = {
	target: "any",
	courseIds: [],
	minParty: null,
	maxParty: null,
	daysOfWeek: [],
};

/** 決まりを選ぶのに要る、予約の中身 */
export type PolicyBooking = {
	serviceDate: string;
	partySize: number;
	courseIds: readonly string[];
};

export function matchesConditions(conditions: PolicyConditions, booking: PolicyBooking): boolean {
	const { target, courseIds, minParty, maxParty, daysOfWeek } = conditions;
	const hasCourse = booking.courseIds.length > 0;
	if (target === "course" && !hasCourse) return false;
	if (target === "seat" && hasCourse) return false;
	if (target === "course" && courseIds.length > 0 && !booking.courseIds.some((id) => courseIds.includes(id)))
		return false;
	if (minParty !== null && booking.partySize < minParty) return false;
	if (maxParty !== null && booking.partySize > maxParty) return false;
	return daysOfWeek.length === 0 || daysOfWeek.includes(dayOfWeek(booking.serviceDate));
}

/** 上から順に見て、最初に当たったもの */
export function choosePolicy<T extends { conditions: PolicyConditions; priority: number }>(
	policies: readonly T[],
	booking: PolicyBooking,
): T | null {
	return (
		[...policies]
			.sort((a, b) => a.priority - b.priority)
			.find((policy) => matchesConditions(policy.conditions, booking)) ?? null
	);
}

/** はじめの値。店が変えられる。率だけを持ち、金額は店が入れる */
export const POLICY_DEFAULTS: Readonly<Record<"course" | "seat", Pick<CancellationPolicy, "tiers" | "noShowRateBp">>> =
	{
		course: {
			tiers: [
				{ unit: "day", before: 1, rateBp: 3_000 },
				{ unit: "day", before: 0, rateBp: 5_000 },
			],
			noShowRateBp: 10_000,
		},
		seat: { tiers: [], noShowRateBp: 5_000 },
	};

export const RULE_PROBLEMS = [
	...POLICY_PROBLEMS,
	"party_range",
	"average_required",
	"course_or_amount_required",
] as const;
export type RuleProblem = (typeof RULE_PROBLEMS)[number];
/** 公開を止める間違い。空なら公開してよい */
export function checkRule(policy: CancellationPolicy, conditions: PolicyConditions): RuleProblem[] {
	const problems: RuleProblem[] = [...checkPolicy(policy)];
	const { minParty, maxParty, target } = conditions;
	if (minParty !== null && maxParty !== null && minParty > maxParty) problems.push("party_range");
	const hasNoBase = !policy.amountMinor && !policy.averageSpendMinor;
	// 席だけの予約には、率を掛ける元の額が無い。入れないと «決まりはあるのに請求は 0 円» になる
	if (policy.kind === "card_guarantee" && target !== "course" && hasNoBase) problems.push("average_required");
	if (policy.kind === "prepay" && target !== "course" && !policy.amountMinor)
		problems.push("course_or_amount_required");
	return problems;
}

export const RULE_CAUTIONS = ["contacted_full_rate", "seat_rate_high"] as const;
export type RuleCaution = (typeof RULE_CAUTIONS)[number];
/** 公開はできるが、客とのもめごとになりやすい所 */
export function cautionsOf(policy: CancellationPolicy, conditions: PolicyConditions): RuleCaution[] {
	const cautions: RuleCaution[] = [];
	if (policy.kind === "none") return cautions;
	// 連絡のあった取消で全額は、平均的な損害を越えて無効になりやすい
	if (policy.tiers.some((tier) => tier.rateBp >= 10_000)) cautions.push("contacted_full_rate");
	const usesAverage = conditions.target !== "course" && !policy.amountMinor && Boolean(policy.averageSpendMinor);
	if (usesAverage && policy.noShowRateBp > 7_000) cautions.push("seat_rate_high");
	return cautions;
}

/** 客が今払う額。カードを預かるだけなら 0 */
export const dueNowMinor = (terms: Pick<CancellationTerms, "kind" | "baseMinor">): number =>
	terms.kind === "deposit" || terms.kind === "prepay" ? terms.baseMinor : 0;

// ---- 客に見せる文 ----

/** キャンセル料を請求できるのは、来店の予定日からこの日数まで。同意の文にも書く */
export const FEE_CLAIM_DAYS = 30;
/** 予約の時刻からこの分を過ぎても連絡が無ければ «来なかった» とする */
export const NO_SHOW_AFTER_MINUTES = 30;

export type PolicyText = {
	/** いま払うのか、払わないのか */
	summary: string;
	/** いつ・いくら。上から早い順、最後が «連絡なし» */
	fees: readonly { when: string; fee: string }[];
	notes: readonly string[];
	/** カードを預かる・払うことへの同意の文。決まりが «カードなし» なら null */
	consent: string | null;
};
export type PolicyTextInput = {
	policy: CancellationPolicy;
	storeName: string;
	currency: string;
	locale: string;
	/** 予約が決まっているとき。日付と金額を入れて見せる */
	booking?: { terms: CancellationTerms; visit: VisitTime };
};

export function formatMoney(minor: number, currency: string, locale: string): string {
	const isJapanese = locale.startsWith("ja");
	if (currency === "JPY") {
		const digits = String(Math.abs(minor)).replace(/\B(?=(\d{3})+$)/g, ",");
		return `${minor < 0 ? "−" : ""}${isJapanese ? "" : "¥"}${digits}${isJapanese ? "円" : ""}`;
	}
	const format = new Intl.NumberFormat(isJapanese ? "ja-JP" : "en-US", { style: "currency", currency });
	return format.format(minor / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
}
const percent = (rateBp: number) => `${rateBp / 100}%`;

type Phrases = {
	free: string;
	contacted: string;
	noShow: string;
	/** 段の始まり。date は予約が決まっているときだけ */
	from: {
		day: (before: number, date: string | null) => string;
		minute: (before: number, time: string, date: string | null) => string;
		hours: (count: number) => string;
	};
	/** 無料の最後 */
	until: {
		day: (before: number, date: string | null) => string;
		minute: (before: number, time: string, date: string | null) => string;
		hours: (count: number) => string;
	};
	withRate: (fee: string, rate: string) => string;
	/** averageOfParty: 予約が決まっていて、人数分の額を出すとき */
	base: Record<FeeBase | "averageOfParty", string>;
	rate: (base: string, rate: string) => string;
	summary: Record<PolicyKind, (amount: string | null, max: string | null) => string>;
	notes: (input: { storeName: string; basis: string | null; hasParty: boolean }) => string[];
	consent: Record<Exclude<PolicyKind, "none">, (storeName: string, amount: string, max: string) => string>;
	theAmount: string;
	date: (date: string) => string;
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthDay = (date: string) => date.split("-").slice(1).map(Number) as [number, number];

const dayJa = (before: number) => (before === 0 ? "当日" : before === 1 ? "前日" : `${before}日前`);
const dayEn = (before: number) =>
	before === 0 ? "the same day" : before === 1 ? "the day before" : `${before} days before`;

const JA: Phrases = {
	free: "無料",
	contacted: "ご連絡のあるキャンセル",
	noShow: "ご連絡なくお越しにならない場合",
	from: {
		day: (before, date) => {
			const label = before === 0 ? "当日（ご連絡あり）" : dayJa(before);
			return date ? `${date} ${label}` : label;
		},
		minute: (before, time, date) => (date ? `${date} ${time}から` : `${dayJa(before)}の${time}から`),
		hours: (count) => `ご来店の${count}時間前から`,
	},
	until: {
		day: (before, date) => (date ? `${date}（${dayJa(before)}）まで` : `${dayJa(before)}まで`),
		minute: (before, time, date) => (date ? `${date} ${time}まで` : `${dayJa(before)}の${time}まで`),
		hours: (count) => `ご来店の${count}時間前まで`,
	},
	withRate: (fee, rate) => `${fee}（${rate}）`,
	base: {
		course: "コース料金",
		average: "平均のご利用額（お一人）",
		averageOfParty: "平均のご利用額（人数分）",
		amount: "お支払いの額",
	},
	rate: (base, rate) => `${base}の${rate}`,
	summary: {
		none: () => "カードの登録は不要です。",
		card_guarantee: (_amount, max) =>
			max
				? `今は請求されません。下記のキャンセル料が発生した場合のみ、最大 ${max}を請求します。`
				: "今は請求されません。下記のキャンセル料が発生した場合のみ請求します。",
		deposit: (amount) =>
			amount
				? `ご予約のときに${amount}をお支払いいただき、当日のお会計から差し引きます。`
				: "ご予約のときに一部をお支払いいただき、当日のお会計から差し引きます。",
		prepay: (amount) =>
			amount ? `ご予約のときに${amount}をお支払いいただきます。` : "ご予約のときに代金をお支払いいただきます。",
	},
	notes: ({ storeName, basis, hasParty }) => [
		`この予約の契約は、お客様と${storeName}の間で成立します。`,
		`予約の時刻を${NO_SHOW_AFTER_MINUTES}分過ぎてもご連絡がないときは、ご連絡のないキャンセルとして扱います。`,
		...(hasParty ? ["人数が減ったときは、減った人数分に上記の割合を適用します。"] : []),
		"お店の都合によるキャンセルと、災害や交通機関の運休でお越しになれない場合は、キャンセル料は発生しません。",
		...(basis ? [`キャンセル料の根拠: ${basis}`] : []),
	],
	consent: {
		card_guarantee: (storeName, _amount, max) =>
			`カード情報を${storeName}のために保存し、上記のキャンセル料が発生した場合に限り、最大 ${max}を、ご来店の予定日から${FEE_CLAIM_DAYS}日以内に 1 回、このカードへ請求することに同意します。今は請求されません。ご来店のあと、カード情報は削除されます。`,
		deposit: (storeName, amount) => `${storeName}へ${amount}を支払うことと、上記のキャンセルポリシーに同意します。`,
		prepay: (storeName, amount) => `${storeName}へ${amount}を支払うことと、上記のキャンセルポリシーに同意します。`,
	},
	theAmount: "下記の金額",
	date: (date) => {
		const [month, day] = monthDay(date);
		return `${month}月${day}日`;
	},
};
const EN: Phrases = {
	free: "Free",
	contacted: "Cancelled with notice",
	noShow: "No-show without notice",
	from: {
		day: (before, date) => {
			const label = before === 0 ? "the same day, with notice" : dayEn(before);
			return date ? `${date} (${label})` : label.charAt(0).toUpperCase() + label.slice(1);
		},
		minute: (before, time, date) => (date ? `From ${date}, ${time}` : `From ${time}, ${dayEn(before)}`),
		hours: (count) => `From ${count} hours before your visit`,
	},
	until: {
		day: (before, date) => `Until ${date ?? dayEn(before)}`,
		minute: (before, time, date) => (date ? `Until ${date}, ${time}` : `Until ${time}, ${dayEn(before)}`),
		hours: (count) => `Until ${count} hours before your visit`,
	},
	withRate: (fee, rate) => `${fee} (${rate})`,
	base: {
		course: "the course price",
		average: "the average spend per person",
		averageOfParty: "the average spend for your party",
		amount: "the deposit",
	},
	rate: (base, rate) => `${rate} of ${base}`,
	summary: {
		none: () => "No card needed.",
		card_guarantee: (_amount, max) =>
			max
				? `You won't be charged now. Up to ${max} is charged only if a cancellation fee below applies.`
				: "You won't be charged now. You are charged only if a cancellation fee below applies.",
		deposit: (amount) => `You pay ${amount ?? "a deposit"} when you book. It is taken off your bill on the day.`,
		prepay: (amount) => `You pay ${amount ?? "in full"} when you book.`,
	},
	notes: ({ storeName, basis, hasParty }) => [
		`This reservation is a contract between you and ${storeName}.`,
		`If you haven't arrived or contacted the restaurant ${NO_SHOW_AFTER_MINUTES} minutes after your reservation time, it is treated as a no-show.`,
		...(hasParty ? ["If your party gets smaller, the rate applies to the people who cancelled."] : []),
		"There is no fee if the restaurant cancels, or if a disaster or transport shutdown stops you from coming.",
		...(basis ? [`How the fee is set: ${basis}`] : []),
	],
	consent: {
		card_guarantee: (storeName, _amount, max) =>
			`I agree that my card is saved for ${storeName}, and that up to ${max} may be charged to it once, within ${FEE_CLAIM_DAYS} days of the reservation date, only if a cancellation fee above applies. I won't be charged now. The card is removed after my visit.`,
		deposit: (storeName, amount) => `I agree to pay ${amount} to ${storeName} and to the cancellation policy above.`,
		prepay: (storeName, amount) => `I agree to pay ${amount} to ${storeName} and to the cancellation policy above.`,
	},
	theAmount: "the amount shown",
	date: (date) => {
		const [month, day] = monthDay(date);
		return `${MONTHS[month - 1]} ${day}`;
	},
};

/** 予約が決まる前の、率を掛ける元。「◯◯の30%」の◯◯。予約が決まったあとは、写しの baseKind が正 */
export function baseKindOf(policy: CancellationPolicy, target: PolicyTarget | null): FeeBase {
	if (policy.amountMinor) return "amount";
	if (target === "course" || (target === null && !policy.averageSpendMinor)) return "course";
	return policy.averageSpendMinor ? "average" : "course";
}

/** 決まりを、客に見せる文にする。日本語のほかは英語で出す */
export function policyText(input: PolicyTextInput, baseKind: FeeBase): PolicyText {
	const { policy, storeName, currency, booking } = input;
	const t = input.locale.startsWith("ja") ? JA : EN;
	const money = (minor: number) => formatMoney(minor, currency, input.locale);
	const terms = booking?.terms ?? null;
	const amount = terms && dueNowMinor(terms) > 0 ? money(dueNowMinor(terms)) : null;
	const max = terms ? money(terms.maxFeeMinor) : null;
	if (policy.kind === "none") {
		return { summary: t.summary.none(null, null), fees: [], notes: [], consent: null };
	}

	const feeOf = (rateBp: number) => {
		if (rateBp === 0) return t.free;
		if (!terms) return t.rate(t.base[baseKind], percent(rateBp));
		const isOfParty = terms.baseKind === "average" && terms.partySize > 1;
		const rate = t.rate(t.base[isOfParty ? "averageOfParty" : terms.baseKind], percent(rateBp));
		const fee = money(Math.min(applyRate(terms.baseMinor, rateBp), terms.maxFeeMinor));
		return t.withRate(fee, rate);
	};
	const visit = booking?.visit;
	const steps = feeSchedule(policy, visit ?? SAMPLE_VISIT);
	// 頭に «0%» の段があっても、無料の期限は請求が始まる所
	const firstCharged = steps.findIndex((step) => step.tier.rateBp > 0);
	const charged = firstCharged < 0 ? [] : steps.slice(firstCharged);
	return {
		summary: t.summary[policy.kind](amount, max),
		fees: [
			// 無料の期限を先に言う。客がいちばん知りたいのは «いつまでなら無料か»
			{ when: charged[0] ? edgeText("until", charged[0], t, visit) : t.contacted, fee: t.free },
			...charged.map((step) => ({ when: edgeText("from", step, t, visit), fee: feeOf(step.tier.rateBp) })),
			{ when: t.noShow, fee: feeOf(policy.noShowRateBp) },
		],
		notes: t.notes({
			storeName,
			basis: policy.basisNote?.trim() || null,
			hasParty: policy.amountPer === "person" && (terms ? terms.partySize > 1 : true),
		}),
		consent: t.consent[policy.kind](storeName, amount ?? t.theAmount, max ?? t.theAmount),
	};
}

type Step = { tier: CancelTier; fromMs: number };
/** 予約が決まっていないときも «早い順» に並べるため、仮の来店で数える */
const SAMPLE_VISIT: VisitTime = {
	startMs: Date.UTC(2026, 0, 31, 19),
	serviceDate: "2026-01-31",
	timeZone: "UTC",
	dayEndHour: 29,
};

/** 段の境目の言い方。日で区切る決まりは «前日»、時刻で区切る決まりは «◯日 18:00» */
function edgeText(edge: "from" | "until", { tier, fromMs }: Step, t: Phrases, visit: VisitTime | undefined): string {
	const say = t[edge];
	if (tier.unit === "day" && (tier.minute === undefined || tier.minute === null)) {
		const before = edge === "until" ? tier.before + 1 : tier.before;
		return say.day(before, visit ? t.date(addDays(visit.serviceDate, -before)) : null);
	}
	if (visit) {
		const at = toServiceTime(new Date(fromMs), visit.timeZone, visit.dayEndHour);
		return say.minute(tier.before, formatMinute(at.minute), t.date(at.serviceDate));
	}
	return tier.unit === "hour" ? say.hours(tier.before) : say.minute(tier.before, formatMinute(tier.minute!), null);
}

/** 1 行ずつの文。同意の控えと、文だけを出す画面が使う */
export function policyTextLines(text: PolicyText): string[] {
	return [text.summary, ...text.fees.map(({ when, fee }) => `${when}: ${fee}`), ...text.notes];
}

// ---- 保存する形（reservation_policies.conditions） ----

export const conditionsToJson = (conditions: PolicyConditions) => ({
	target: conditions.target,
	course_ids: [...conditions.courseIds],
	min_party: conditions.minParty,
	max_party: conditions.maxParty,
	days_of_week: [...conditions.daysOfWeek],
});
/** 形が合わないときは null。読めない条件を «すべての予約» と読まない */
export function conditionsFromJson(value: unknown): PolicyConditions | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	const row = value as Record<string, unknown>;
	const target = row.target === undefined ? "any" : POLICY_TARGETS.find((item) => item === row.target);
	const { course_ids: courseIds = [], days_of_week: daysOfWeek = [] } = row;
	const minParty = row.min_party ?? null;
	const maxParty = row.max_party ?? null;
	const isCount = (item: unknown): item is number | null => item === null || Number.isInteger(item);
	if (!target || !isCount(minParty) || !isCount(maxParty)) return null;
	if (!Array.isArray(courseIds) || !courseIds.every((id): id is string => typeof id === "string")) return null;
	if (!Array.isArray(daysOfWeek) || !daysOfWeek.every((day): day is number => Number.isInteger(day))) return null;
	return { target, courseIds, minParty, maxParty, daysOfWeek };
}
