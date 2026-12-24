import type { PublicCoupon } from "@shared/contracts/coupons";
import type { BookingFormat } from "@/features/booking/lib/format";
import i18n from "@/lib/i18n";

/** これ以上の間隔は «1 回限り» として見せる（店向けアプリの見本と同じ） */
const ONCE_DAYS = 3650;

export type CouponTerms = Omit<PublicCoupon, "id" | "title">;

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
