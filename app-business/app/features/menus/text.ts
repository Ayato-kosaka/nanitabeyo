import { nfkc, toKatakana } from "@shared/domain/import/text";
import type { MenuItem, ServingSlot } from "@shared/domain/menu";
import { formatMoney } from "@shared/domain/paymentPolicy";
import { toServiceTime } from "@shared/domain/serviceDate";
import { getLocale, type Translate } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDateShort, formatMinute, joinDateTime } from "../../lib/time";
import type { menuMessages } from "./messages";
import { shownPrices } from "./serving";
import { slotChoiceOf } from "./slots";

export const money = (amount: number, currency = "JPY") => formatMoney(amount, currency, getLocale());

/** 店舗の現地時刻で «12/24（木） 18:30» */
export function useWhen(): (ms: number) => string {
	const { store } = useStore();
	return (ms) => {
		const { serviceDate, minute } = toServiceTime(new Date(ms), store.timeZone, 24);
		return joinDateTime(formatDateShort(serviceDate, getLocale()), formatMinute(minute));
	};
}

/** «からあげ» で «カラアゲ» も «ｶﾗｱｹﾞ» も一致する */
export const searchKey = (text: string) => toKatakana(nfkc(text).toLowerCase()).replace(/\s/g, "");
export const matchesSearch = (item: MenuItem, key: string) =>
	key === "" || searchKey(`${item.name} ${item.dishCategory?.name ?? ""}`).includes(key);

type T = Translate<keyof (typeof menuMessages)["ja"]>;
/** 提供の時間帯。指定の無い料理は終日 */
export const slotsText = (slots: readonly ServingSlot[], t: T) => t(`slot_${slotChoiceOf(slots)}`);
export const serveTimeText = (
	{ serveFromMinute: from, serveUntilMinute: until }: Pick<MenuItem, "serveFromMinute" | "serveUntilMinute">,
	t: T,
) =>
	from === null || until === null
		? t("serveAlways")
		: t("timeRange", { from: formatMinute(from), until: formatMinute(until) });
/** 店内の価格。昼の価格を別に登録した料理は、両方を並べる */
export function pricesText(item: Parameters<typeof shownPrices>[0], t: T): string {
	const { amount, lunch } = shownPrices(item);
	if (amount === null) return t("noPrice");
	return lunch === null ? money(amount) : t("priceBoth", { price: money(amount), lunch: money(lunch) });
}
/** 掲載する期間 */
export function periodText({ listedFrom, listedUntil }: Pick<MenuItem, "listedFrom" | "listedUntil">, t: T): string {
	const from = listedFrom && formatDateShort(listedFrom, getLocale());
	const until = listedUntil && formatDateShort(listedUntil, getLocale());
	if (from && until) return t("range_both", { from, until });
	if (from) return t("range_from", { from });
	return until ? t("range_until", { until }) : t("periodAlways");
}
