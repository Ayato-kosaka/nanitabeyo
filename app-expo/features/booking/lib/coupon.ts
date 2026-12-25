import type { PublicCoupon } from "@shared/contracts/coupons";
import type { BookingFormat } from "@/features/booking/lib/format";
import i18n from "@/lib/i18n";

/** これ以上の間隔は «1 回限り» として見せる（店向けアプリの見本と同じ） */
const ONCE_DAYS = 3650;

export type CouponTerms = Omit<PublicCoupon, "id" | "title">;

/** 一覧の応答。名称のほかは、返さない版の API があるため省略可とする */
export type CouponSummary = Pick<PublicCoupon, "title"> &
	Partial<
		Pick<PublicCoupon, "id" | "benefitKind" | "benefitMinor" | "percentBp" | "currency" | "minSpendMinor" | "audience">
	>;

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

/** 店舗提案のカードのクーポン券。「ビール1杯無料」と「会計￥3,000以上（税込）」に分けて持つ */
export type CouponTeaser = { benefit: string; condition: string | null };

/**
 * #2234 【設計】店舗提案のカードには、受け取れる内容と、利用に必要な会計額だけを書く。会計額の条件が無ければ、何も付けない。
 *
 * 種類を返さない版の API では null（表示しない）。割引でも名称しか分からず、「平日限定のお会計割引クーポン」のように、
 * 受け取れる内容の無い 1 行になるため。
 */
export function couponTeaser(coupon: CouponSummary, format: Pick<BookingFormat, "money">): CouponTeaser | null {
	const { benefitKind, minSpendMinor, currency } = coupon;
	if (!benefitKind) return null;
	return {
		benefit: couponHeadline(coupon, format),
		condition:
			minSpendMinor && currency
				? i18n.t("Booking.coupon.minSpend", { amount: format.money(minSpendMinor, currency) })
				: null,
	};
}

/** 店舗詳細のクーポン券に書く、必要な会計額と期限。始まる前のクーポンでは、利用できる来店日の期間を書く */
export function couponNote(
	{ minSpendMinor, currency, validFrom, validUntil }: PublicCoupon,
	{ money, date, monthDay }: Pick<BookingFormat, "money" | "date" | "monthDay">,
	today: string,
): string {
	const t = (key: string, values?: Record<string, string>) => i18n.t(`Booking.coupon.${key}`, values);
	return [
		minSpendMinor > 0 ? t("minSpend", { amount: money(minSpendMinor, currency) }) : null,
		validFrom <= today
			? t("until", { date: monthDay(validUntil) })
			: t("period", { from: date(validFrom), to: date(validUntil) }),
	]
		.filter(Boolean)
		.join(t("termSeparator"));
}

/** 「1組に／つき1つまで」と 2 行に分かれないようにする。U+2060 は、幅が無く、その位置での改行だけを禁じる文字 */
const keepTogether = (terms: string) => terms.replace(/につき/g, "に\u2060つき");

/**
 * クーポンの表示項目。店舗詳細・予約の選択・予約の詳細のどこでも、これを使う。
 *
 * - headline: 受け取れる内容
 * - name: 店舗が付けた名称。品の提供では headline と同じ文になるため null
 * - terms: 利用の条件。1 行にまとめる
 * - period: 利用できる来店日。日時を選ぶ前だけ必要になる
 */
export function couponText(
	coupon: CouponTerms & Pick<PublicCoupon, "title">,
	format: Pick<BookingFormat, "money" | "date">,
) {
	const { title, benefitKind, currency, minSpendMinor, perPartyLimit, audience, reuseDays } = coupon;
	const { money, date } = format;
	const t = (key: string, values?: Record<string, string | number>) => i18n.t(`Booking.coupon.${key}`, values);
	const headline = couponHeadline(coupon, format);
	const terms = [
		minSpendMinor > 0 ? t("minSpend", { amount: money(minSpendMinor, currency) }) : null,
		benefitKind === "item" ? t("item", { n: perPartyLimit }) : null,
		audience === "first_visit"
			? t("firstVisit")
			: reuseDays >= ONCE_DAYS
				? t("onceOnly")
				: reuseDays > 0
					? t("reuse", { n: reuseDays })
					: null,
	].filter((line) => line !== null);
	return {
		headline,
		name: benefitKind === "item" || title === headline ? null : title,
		terms: terms.length > 0 ? keepTogether(terms.join(t("termSeparator"))) : null,
		period: t("period", { from: date(coupon.validFrom), to: date(coupon.validUntil) }),
	};
}

/**
 * 並べる順。いま使えるものを終了日の早い順に置き、始まる前のものを後ろに続ける。
 *
 * #2234 【設計】店舗提案（API が選ぶ 1 件）と店舗詳細の 1 件目を同じ特典にするため、規則を API とそろえる。
 */
export function sortCoupons<T extends Pick<PublicCoupon, "id" | "validFrom" | "validUntil">>(
	coupons: readonly T[],
	today: string,
): T[] {
	const keyOf = ({ id, validFrom, validUntil }: T) =>
		validFrom <= today ? `0${validUntil}${id}` : `1${validFrom}${validUntil}${id}`;
	return [...coupons].sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
}
