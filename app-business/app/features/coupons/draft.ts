import type { CouponView, UpdateCouponInput } from "@shared/contracts/coupons";
import { checkCoupon, minSpendFor, premiumLimit, type CouponProblem } from "@shared/domain/coupon";
import { addDays } from "@shared/domain/serviceDate";
import { ONCE_DAYS } from "./text";

/** 入力の途中の値。金額の欄は空にできる */
export type CouponDraft = Omit<UpdateCouponInput, "lockNo" | "minSpendMinor"> & { minSpendMinor: number | null };

export const REUSE_CHOICES = [0, 30, 90, ONCE_DAYS] as const;
/** はじめの期間。長くしすぎると、値上げや休業のときに止めるのを忘れる */
const FIRST_DAYS = 60;

export const newDraft = (today: string): CouponDraft => ({
	title: "",
	benefitKind: "item",
	benefitMinor: null,
	percentBp: null,
	minSpendMinor: 0,
	perPartyLimit: 1,
	audience: "all",
	reuseDays: 0,
	validFrom: today,
	validUntil: addDays(today, FIRST_DAYS),
});

export const draftOf = (coupon: CouponView): CouponDraft => ({
	title: coupon.title,
	benefitKind: coupon.benefitKind,
	benefitMinor: coupon.benefitMinor,
	percentBp: coupon.percentBp,
	minSpendMinor: coupon.minSpendMinor,
	perPartyLimit: coupon.perPartyLimit,
	audience: coupon.audience,
	reuseDays: coupon.reuseDays,
	validFrom: coupon.validFrom,
	validUntil: coupon.validUntil,
});

/** 複製。過ぎた期間のまま作ると、作った瞬間に終わっているので、今日からにする */
export const copyOf = (coupon: CouponView, today: string): CouponDraft => {
	const fresh = newDraft(today);
	const isPast = coupon.validUntil < today;
	return {
		...draftOf(coupon),
		validFrom: coupon.validFrom < today ? today : coupon.validFrom,
		validUntil: isPast ? fresh.validUntil : coupon.validUntil,
	};
};

/** 画面の値 → 送る値。種類に合わない欄を空にそろえる（種類を行き来しても、前の入力は画面に残す） */
export function toFields(draft: CouponDraft): Omit<UpdateCouponInput, "lockNo"> {
	const isPercent = draft.benefitKind === "percent_off";
	return {
		...draft,
		title: draft.title.trim(),
		benefitMinor: isPercent ? null : draft.benefitMinor,
		percentBp: isPercent ? draft.percentBp : null,
		minSpendMinor: draft.minSpendMinor ?? 0,
		// 割引は会計に 1 回だけ効く。個数を持つのは品だけ
		perPartyLimit: draft.benefitKind === "item" ? draft.perPartyLimit : 1,
		// 初めての方向けは、来店のあとは使えない。予約を 2 件取って 2 回使うことも防ぐ
		reuseDays: draft.audience === "first_visit" ? ONCE_DAYS : draft.reuseDays,
	};
}

export function problemsOf(draft: CouponDraft, currency: string): CouponProblem[] {
	const problems = checkCoupon({ ...toFields(draft), currency, isActive: true });
	return draft.minSpendMinor === null ? [...problems, "min_spend_invalid"] : problems;
}

/** 無料で提供できる合計の上限と、いまの合計・足りる最低会計額 */
export function premiumOf(draft: CouponDraft): { limit: number; total: number; minSpend: number } {
	const price = draft.benefitMinor ?? 0;
	return {
		limit: premiumLimit(draft.minSpendMinor ?? 0),
		total: price * draft.perPartyLimit,
		minSpend: minSpendFor(price, draft.perPartyLimit),
	};
}
