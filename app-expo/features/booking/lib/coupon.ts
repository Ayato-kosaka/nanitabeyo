import type { PublicCoupon } from "@shared/contracts/coupons";
import type { BookingFormat } from "@/features/booking/lib/format";
import i18n from "@/lib/i18n";

/** これ以上の間隔は «1 回限り» として見せる（店向けアプリの見本と同じ） */
const ONCE_DAYS = 3650;

export type CouponTerms = Omit<PublicCoupon, "id" | "title">;

type Translate = (key: string, values?: Record<string, string | number>) => string;
const t: Translate = (key, values) => i18n.t(`Booking.coupon.${key}`, values);

/**
 * #2404 券に書く 1 行。「ビール1杯無料」「会計から10%割引」のように、受け取れる内容を書く。
 *
 * 割引は、店舗が付けた名称が長くても短い文になるように、種類と数値から組み立てる。
 * 品の提供は、対象の品を示す項目が名称だけのため、名称をそのまま使う。
 */
export function couponHeadline(coupon: PublicCoupon, { money }: Pick<BookingFormat, "money">): string {
	const { title, benefitKind, benefitMinor, percentBp, currency, audience } = coupon;
	const benefit =
		benefitKind === "percent_off" && percentBp
			? t("percent_off", { n: percentBp / 100 })
			: benefitKind === "amount_off" && benefitMinor
				? t("amount_off", { amount: money(benefitMinor, currency) })
				: title;
	return audience === "first_visit" ? t("firstVisitBenefit", { benefit }) : benefit;
}

/** #2404 券に必ず書く、必要な会計額と期限。始まる前のクーポンでは、利用できる来店日の期間を書く */
export function couponNotes(
	{ minSpendMinor, currency, validFrom, validUntil }: PublicCoupon,
	{ money, monthDay }: Pick<BookingFormat, "money" | "monthDay">,
	today: string,
): string[] {
	return [
		...(minSpendMinor > 0 ? [t("minSpendShort", { amount: money(minSpendMinor, currency) })] : []),
		validFrom <= today
			? t("until", { date: monthDay(validUntil) })
			: t("period", { from: monthDay(validFrom), to: monthDay(validUntil) }),
	];
}

/** 並べる順。利用できるものを期限の早い順に置き、始まる前のものを後に続ける（店舗提案で選ぶ 1 件と同じ規則） */
export function sortCoupons<T extends Pick<PublicCoupon, "id" | "validFrom" | "validUntil">>(
	coupons: readonly T[],
	today: string,
): T[] {
	const keyOf = ({ id, validFrom, validUntil }: T) =>
		validFrom <= today ? `0${validUntil}${id}` : `1${validFrom}${validUntil}${id}`;
	return [...coupons].sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
}

/** クーポンの割引と条件を文にする。条件は、予約する前に 1 つ残らず見せる */
export function couponText(coupon: CouponTerms, { money, date }: Pick<BookingFormat, "money" | "date">) {
	const { benefitKind, benefitMinor, percentBp, currency, minSpendMinor, perPartyLimit, audience, reuseDays } = coupon;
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
