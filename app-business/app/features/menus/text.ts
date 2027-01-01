import { nfkc, toKatakana } from "@shared/domain/import/text";
import { SERVING_SLOTS, type MenuItem, type ServingSlot } from "@shared/domain/menu";
import { formatMoney } from "@shared/domain/paymentPolicy";
import { toServiceTime } from "@shared/domain/serviceDate";
import { getLocale, type Translate } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { addDays, formatDateShort, formatMinute, joinDateTime } from "../../lib/time";
import type { menuMessages } from "./messages";
import { shownPrices, stockChoiceOf } from "./serving";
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
/** 店内の価格。ランチの価格を別に登録した料理は、両方を並べる */
export function pricesText(item: Parameters<typeof shownPrices>[0], t: T): string {
	const { amount, lunch } = shownPrices(item);
	const text = (value: number | null) => (value === null ? t("noPrice") : money(value));
	return lunch === null ? text(amount) : t("priceBoth", { price: text(amount), lunch: text(lunch) });
}
/**
 * 本日売り切れが販売中に戻る日。«明日» は、店舗の現地の日付で翌日に当たる場合だけ付ける。
 * 営業日が変わる前の深夜（12/25 の 1 時。営業日は 12/24）では、戻る日は «本日» になる
 */
export function backDayText(serviceDate: string, nowMs: number, timeZone: string, t: T): string {
	const day = addDays(serviceDate, 1);
	const date = formatDateShort(day, getLocale());
	const { serviceDate: calendarDate } = toServiceTime(new Date(nowMs), timeZone, 24);
	if (day === calendarDate) return t("dayToday", { date });
	return day === addDays(calendarDate, 1) ? t("dayTomorrow", { date }) : date;
}
/**
 * 販売状況の文。parts は時間帯ごとの状態、until は販売中に戻る時点。
 * 一方の時間帯だけの売り切れでは、もう一方が販売中であることも示す（書かないと、料理の全体が売り切れに見える）
 */
export function stockTexts(
	item: Parameters<typeof stockChoiceOf>[0],
	backDay: string,
	t: T,
): { parts: readonly { text: string; isSoldOut: boolean }[]; until: string | null } {
	const choice = stockChoiceOf(item);
	if (choice === "available") return { parts: [{ text: t("stockNow_available"), isSoldOut: false }], until: null };
	if (choice === "lunch" || choice === "dinner")
		return {
			parts: SERVING_SLOTS.map((slot) => ({
				text: t(slot === choice ? `soldOutNow_${slot}` : `onSaleNow_${slot}`),
				isSoldOut: slot === choice,
			})),
			until: t(`soldOutBack_${choice}`, { date: backDay }),
		};
	return {
		parts: [{ text: t(`soldOutNow_${choice}`), isSoldOut: true }],
		until: choice === "until_back" ? t("soldOutStays") : t("soldOutBack", { date: backDay }),
	};
}
/** 掲載する期間 */
export function periodText({ listedFrom, listedUntil }: Pick<MenuItem, "listedFrom" | "listedUntil">, t: T): string {
	const from = listedFrom && formatDateShort(listedFrom, getLocale());
	const until = listedUntil && formatDateShort(listedUntil, getLocale());
	if (from && until) return t("range_both", { from, until });
	if (from) return t("range_from", { from });
	return until ? t("range_until", { until }) : t("periodAlways");
}
