/**
 * #2197 クーポンの規則（正本）。
 *
 * 【設計】
 * - 品物をつけるクーポンは景品の規制に当たる。上限は «会計が 1,000 円未満なら 200 円、以上なら 20%»。
 *   会計から引くクーポンは値引きなので上限が無い。DB の CHECK（`ads.coupons`）と同じ式で、
 *   画面は保存する前にここで止める。
 * - 1 枚に 1 種類だけ。«品物か割引か» を客に選ばせると、割引のほうも景品として扱われる。
 * - 口コミや投稿を条件にする項目は持たない（店の広告とみなされうる）。
 */
import { mulDiv } from "./money";
import type { ReservationStatus } from "./reservationStatus";

export const COUPON_BENEFITS = ["item", "amount_off", "percent_off"] as const;
export type CouponBenefit = (typeof COUPON_BENEFITS)[number];
export const COUPON_AUDIENCES = ["all", "first_visit"] as const;
export type CouponAudience = (typeof COUPON_AUDIENCES)[number];

export type Coupon = {
	title: string;
	benefitKind: CouponBenefit;
	/** item: その品のふだんの値段（税込）/ amount_off: 引く額 */
	benefitMinor: number | null;
	percentBp: number | null;
	currency: string;
	/** 使える最低の会計（税込） */
	minSpendMinor: number;
	/** 1 組で何個まで */
	perPartyLimit: number;
	audience: CouponAudience;
	/** 来店の営業日。両端を含む */
	validFrom: string;
	validUntil: string;
	isActive: boolean;
};

/** 国の決まり（景品類の総額の上限）。料金ではないのでコードに置く */
const PREMIUM_FLOOR = 200;
const PREMIUM_THRESHOLD = 1000;
const PREMIUM_SHARE = 5;

/** その最低の会計で、1 組につけられる品物の合計の上限 */
export const premiumLimit = (minSpendMinor: number): number =>
	minSpendMinor >= PREMIUM_THRESHOLD ? Math.max(PREMIUM_FLOOR, mulDiv([minSpendMinor], PREMIUM_SHARE)) : PREMIUM_FLOOR;

/** その品物をつけるのに要る、最低の会計。«500 円の飲み物 1 杯は、会計 2,500 円以上の人に出せます» */
export const minSpendFor = (benefitMinor: number, perPartyLimit = 1): number =>
	benefitMinor * perPartyLimit <= PREMIUM_FLOOR ? 0 : benefitMinor * perPartyLimit * PREMIUM_SHARE;

export const COUPON_PROBLEMS = [
	"title_length",
	"benefit_required",
	"benefit_not_allowed",
	"percent_out_of_range",
	"min_spend_invalid",
	"party_limit_out_of_range",
	"dates_invalid",
	"over_premium_limit",
] as const;
export type CouponProblem = (typeof COUPON_PROBLEMS)[number];

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** 保存できない理由。空なら保存できる */
export function checkCoupon(coupon: Coupon): CouponProblem[] {
	const problems: CouponProblem[] = [];
	const isPercent = coupon.benefitKind === "percent_off";
	const { benefitMinor, percentBp, perPartyLimit, minSpendMinor } = coupon;
	const length = [...coupon.title].length;
	const hasBenefit = benefitMinor !== null && Number.isSafeInteger(benefitMinor) && benefitMinor > 0;
	const isPartyLimit = Number.isInteger(perPartyLimit) && perPartyLimit >= 1 && perPartyLimit <= 20;
	const isMinSpend = Number.isSafeInteger(minSpendMinor) && minSpendMinor >= 0;
	if (length < 1 || length > 60) problems.push("title_length");
	if (!isPercent && !hasBenefit) problems.push("benefit_required");
	if (isPercent ? benefitMinor !== null : percentBp !== null) problems.push("benefit_not_allowed");
	if (isPercent && !(Number.isInteger(percentBp) && percentBp! >= 1 && percentBp! <= 10_000)) {
		problems.push("percent_out_of_range");
	}
	if (!isMinSpend) problems.push("min_spend_invalid");
	if (!isPartyLimit) problems.push("party_limit_out_of_range");
	if (!DATE.test(coupon.validFrom) || !DATE.test(coupon.validUntil) || coupon.validFrom > coupon.validUntil) {
		problems.push("dates_invalid");
	}
	if (coupon.benefitKind === "item" && coupon.currency === "JPY" && hasBenefit && isPartyLimit && isMinSpend) {
		if (benefitMinor! * perPartyLimit > premiumLimit(minSpendMinor)) problems.push("over_premium_limit");
	}
	return problems;
}

export type CouponUse = {
	/** 来店の営業日 */
	visitDate: string;
	/** その店のスタッフ・オーナー本人（店向けと一般向けで利用者の ID が同じなので分かる） */
	isOwnStore: boolean;
	/** その店に来たことがあるか */
	hasVisited: boolean;
	/** この人が同じクーポンを使った・使う予定の来店日。取り消し・対象外になったものは入れない */
	otherVisitDates: readonly string[];
	/** 今月あと何枚使えるか。枚数の決まりが無ければ null */
	passesLeft: number | null;
	/** この予約にもう 1 枚ついている */
	hasCouponOnReservation: boolean;
	/** 同じ人が次に使えるまでの日数。店がクーポンごとに決める。0 は毎回使える */
	minDaysBetween: number;
};
export const COUPON_REFUSALS = [
	"inactive",
	"not_started",
	"expired",
	"own_store",
	"already_on_reservation",
	"first_visit_only",
	"used_recently",
	"no_pass_left",
] as const;
export type CouponRefusal = (typeof COUPON_REFUSALS)[number];

const DAY = 86_400_000;
const daysBetween = (a: string, b: string) =>
	Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY;

/** その人がその予約で使えるか。使えない理由は、客に見せる順に 1 つ返す */
export function refuseCoupon(coupon: Coupon, use: CouponUse): CouponRefusal | null {
	if (!coupon.isActive) return "inactive";
	if (use.visitDate < coupon.validFrom) return "not_started";
	if (use.visitDate > coupon.validUntil) return "expired";
	if (use.isOwnStore) return "own_store";
	if (use.hasCouponOnReservation) return "already_on_reservation";
	if (coupon.audience === "first_visit" && use.hasVisited) return "first_visit_only";
	if (use.otherVisitDates.some((date) => daysBetween(date, use.visitDate) < use.minDaysBetween)) return "used_recently";
	if (use.passesLeft !== null && use.passesLeft <= 0) return "no_pass_left";
	return null;
}

/** out_of_period: 予約のあとで、来店日がクーポンの期間の外へ変わった */
export const COUPON_REJECTIONS = [
	"not_visited",
	"not_paid",
	"bill_unknown",
	"below_min_spend",
	"out_of_period",
] as const;
export type CouponRejection = (typeof COUPON_REJECTIONS)[number];
/**
 * 来店・会計のあと、1 組として数えるか。数えない理由は店に見せる。
 * 会計の額が分からない店（POS がつながっていない）は、最低の会計があるときだけ人が確かめる。
 */
export function rejectVisit(
	coupon: Pick<Coupon, "minSpendMinor">,
	visit: { isVisited: boolean; isPosLinked: boolean; billMinor: number | null },
): CouponRejection | null {
	if (!visit.isVisited) return "not_visited";
	if (visit.billMinor === null) return visit.isPosLinked || coupon.minSpendMinor > 0 ? "bill_unknown" : null;
	if (visit.billMinor <= 0) return "not_paid";
	return visit.billMinor < coupon.minSpendMinor ? "below_min_spend" : null;
}

/** 予約に付いたクーポンの状態。check は、会計の条件を満たしたかを店舗が確かめる必要があるもの */
export const COUPON_USE_STATES = ["reserved", "check", "used", "not_used", "released"] as const;
export type CouponUseState = (typeof COUPON_USE_STATES)[number];
export type CouponProgress = { state: CouponUseState; reason: CouponRejection | null };

/**
 * 予約のいまの状態から、クーポンの状態を決める。
 * 取り消しの取り消しや、来店の押し間違いの取り消しにもそのまま付いて行けるよう、前の状態は見ない。
 */
export function couponProgress(
	coupon: Pick<Coupon, "minSpendMinor" | "validFrom" | "validUntil">,
	reservation: { status: ReservationStatus; serviceDate: string; billMinor: number | null },
): CouponProgress {
	const { status, serviceDate, billMinor } = reservation;
	if (status === "cancelled" || status === "deleted") return { state: "released", reason: null };
	if (status === "no_show") return { state: "released", reason: "not_visited" };
	const isInPeriod = coupon.validFrom <= serviceDate && serviceDate <= coupon.validUntil;
	if (!isInPeriod) return { state: "released", reason: "out_of_period" };
	if (status !== "paid" && status !== "left") return { state: "reserved", reason: null };
	const reason = rejectVisit(coupon, { isVisited: true, isPosLinked: false, billMinor });
	if (reason === null) return { state: "used", reason };
	return { state: reason === "bill_unknown" ? "check" : "not_used", reason };
}
