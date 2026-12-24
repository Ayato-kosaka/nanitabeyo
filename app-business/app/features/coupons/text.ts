import type { PublicCoupon } from "@shared/contracts/coupons";
import { formatMoney } from "@shared/domain/paymentPolicy";
import { useMemo } from "react";
import { useLocale, useT } from "../../lib/i18n";
import { formatDate } from "../../lib/time";
import { couponTextMessages } from "./guestMessages";

/** これ以上の間隔は «1 回限り» として見せる */
export const ONCE_DAYS = 3650;

type Terms = Pick<
	PublicCoupon,
	| "benefitKind"
	| "benefitMinor"
	| "percentBp"
	| "currency"
	| "minSpendMinor"
	| "perPartyLimit"
	| "audience"
	| "reuseDays"
	| "validFrom"
	| "validUntil"
>;

/** クーポンの中身を文にする。店舗と来店客に、同じ条件を同じ言葉で見せる */
export function useCouponText() {
	const t = useT(couponTextMessages);
	const locale = useLocale();
	return useMemo(() => {
		const money = (minor: number, currency: string) => formatMoney(minor, currency, locale);
		return {
			benefit: (coupon: Terms): string => {
				switch (coupon.benefitKind) {
					case "item":
						return t("item", { n: coupon.perPartyLimit });
					case "amount_off":
						return t("amount_off", { amount: money(coupon.benefitMinor ?? 0, coupon.currency) });
					case "percent_off":
						return t("percent_off", { n: (coupon.percentBp ?? 0) / 100 });
				}
			},
			conditions: (coupon: Terms): string[] => [
				coupon.minSpendMinor > 0
					? t("minSpend", { amount: money(coupon.minSpendMinor, coupon.currency) })
					: t("noMinSpend"),
				...(coupon.audience === "first_visit" ? [t("firstVisit")] : []),
				...(coupon.audience === "first_visit" || coupon.reuseDays === 0
					? []
					: [coupon.reuseDays >= ONCE_DAYS ? t("onceOnly") : t("reuse", { n: coupon.reuseDays })]),
			],
			period: (coupon: Terms): string =>
				t("period", { from: formatDate(coupon.validFrom, locale), to: formatDate(coupon.validUntil, locale) }),
		};
	}, [t, locale]);
}
