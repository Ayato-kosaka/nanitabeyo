import type { PublicCoupon } from "@shared/contracts/coupons";
import type { BookingFormat } from "@/features/booking/lib/format";
import i18n from "@/lib/i18n";

/** これ以上の間隔は «1 回限り» として見せる（店向けアプリの見本と同じ） */
const ONCE_DAYS = 3650;

export type CouponTerms = Omit<PublicCoupon, "id" | "title">;

/** 一覧の応答。種類と数値は、送らない版の API でも名称だけで表示できるように省略可とする */
export type CouponSummary = Pick<PublicCoupon, "title"> &
	Partial<Pick<PublicCoupon, "benefitKind" | "benefitMinor" | "percentBp" | "currency" | "audience">>;

/**
 * #2234 【設計】特典の内容を 1 行で表す。「ビール1杯無料」「会計から10%引き」のように、受け取れるものを書く。
 *
 * 割引は、店舗が付けた名称が長くても短い文になるように、種類と数値から組み立てる。
 * 品の提供は、対象の品を示す項目が名称だけのため、名称をそのまま使う。
 */
export function couponHeadline(coupon: CouponSummary, { money }: Pick<BookingFormat, "money">): string {
	const { title, benefitKind, benefitMinor, percentBp, currency, audience } = coupon;
	const benefit =
		benefitKind === "percent_off" && percentBp
			? i18n.t("Booking.coupon.percent_off", { n: percentBp / 100 })
			: benefitKind === "amount_off" && benefitMinor && currency
				? i18n.t("Booking.coupon.amount_off", { amount: money(benefitMinor, currency) })
				: title;
	return audience === "first_visit" ? i18n.t("Booking.coupon.firstVisitBenefit", { benefit }) : benefit;
}

/** クーポンの割引と条件を文にする。条件は、予約する前に 1 つ残らず見せる */
export function couponText(coupon: CouponTerms, { money, date }: Pick<BookingFormat, "money" | "date">) {
	const { benefitKind, benefitMinor, percentBp, currency, minSpendMinor, perPartyLimit, audience, reuseDays } = coupon;
	const t = (key: string, values?: Record<string, string | number>) => i18n.t(`Booking.coupon.${key}`, values);
	const benefit = {
		item: () => t("item", { n: perPartyLimit }),
		amount_off: () => t("amount_off", { amount: money(benefitMinor ?? 0, currency) }),
		percent_off: () => t("percent_off", { n: (percentBp ?? 0) / 100 }),
	}[benefitKind]();
	const conditions = [
		minSpendMinor > 0 ? t("minSpend", { amount: money(minSpendMinor, currency) }) : t("noMinSpend"),
		audience === "first_visit"
			? t("firstVisit")
			: reuseDays >= ONCE_DAYS
				? t("onceOnly")
				: reuseDays > 0
					? t("reuse", { n: reuseDays })
					: null,
		t("period", { from: date(coupon.validFrom), to: date(coupon.validUntil) }),
	].filter((line) => line !== null);
	return { benefit, conditions };
}
