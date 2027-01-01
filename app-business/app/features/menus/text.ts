import { nfkc, toKatakana } from "@shared/domain/import/text";
import { SERVING_SLOTS, type MenuItem, type MenuOption, type ServingSlot } from "@shared/domain/menu";
import { formatMoney } from "@shared/domain/paymentPolicy";
import { toServiceTime } from "@shared/domain/serviceDate";
import { getLocale, type Translate } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { addDays, formatDateShort, formatMinute, joinDateTime } from "../../lib/time";
import type { DraftField } from "./itemDraft";
import type { ListingChange } from "./listing";
import type { menuMessages } from "./messages";
import {
	isSoldOutIn,
	releasedSlotOf,
	servesBoth,
	shownPrices,
	stockChoiceOf,
	type Pause,
	type SaveEffect,
	type StockChoice,
} from "./serving";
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
export const slotsText = (slots: readonly ServingSlot[], t: T) => t(`serve_${slotChoiceOf(slots)}`);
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
/** サイズ・追加の名前と、料理の価格との差。時間帯を限定したものは、提供しない時間帯のものが残っている場合も、どの時間帯かを示す */
export function optionText({ name, priceDelta, servingSlot }: Omit<MenuOption, "kind">, t: T): string {
	// 全角のかっこの後ろは、空けなくても離れて見える
	const space = name.endsWith("）") ? "" : " ";
	const delta = priceDelta === 0 ? "" : `${space}${priceDelta > 0 ? "+" : "−"}${money(Math.abs(priceDelta))}`;
	return servingSlot ? t("optionIn", { option: name + delta, slot: t(`serve_${servingSlot}`) }) : name + delta;
}
/**
 * 本日売り切れが販売中に戻る時点。営業日が変わる時刻（店舗の設定）に、API が次の営業日として扱う。
 * 「明日」は、店舗の現地の日付で翌日に当たる場合だけ付ける。営業日が変わる前の深夜（12/25 の 1 時。営業日は 12/24）では、「本日」になる
 */
export function backAtText(
	serviceDate: string,
	nowMs: number,
	{ timeZone, dayEndHour }: { timeZone: string; dayEndHour: number },
	t: T,
): string {
	const back = addDays(serviceDate, 1);
	const date = formatDateShort(back, getLocale());
	const { serviceDate: calendarDate } = toServiceTime(new Date(nowMs), timeZone, 24);
	const isTomorrow = back === addDays(calendarDate, 1);
	const day = back === calendarDate ? t("dayToday", { date }) : isTomorrow ? t("dayTomorrow", { date }) : date;
	// 24 時を超える分が、戻る日の時刻になる（29 は 5:00）
	const hour = dayEndHour - 24;
	return t(hour >= 4 && hour < 12 ? "backAtMorning" : "backAt", { day, time: formatMinute(hour * 60) });
}
/**
 * 販売状況の文。parts は時間帯ごとの状態、until は販売中に戻る時点。
 * 一方の時間帯だけの売り切れでは、もう一方が販売中であることも示す（書かないと、料理の全体が売り切れに見える）
 */
export function stockTexts(
	item: Parameters<typeof stockChoiceOf>[0],
	backAt: string,
	t: T,
	/** 店舗がメニュー全体の提供を停止している時間帯 */
	pause: Pause = { slots: [], isWhole: false },
): { parts: readonly { text: string; isSoldOut: boolean }[]; until: string | null } {
	const choice = stockChoiceOf(item);
	if (pause.isWhole) return { parts: [{ text: pausedText(pause, t), isSoldOut: false }], until: t("pausedUntil") };
	if (pause.slots.length > 0) {
		// 一方の時間帯だけが停止中の場合は、もう一方の販売状況を示す
		const [open] = SERVING_SLOTS.filter((slot) => !pause.slots.includes(slot));
		const isSoldOut = isSoldOutIn(item, open);
		const back = choice === "until_back" ? t("soldOutStays") : t(`soldOutBack_${open}`, { at: backAt });
		return {
			parts: SERVING_SLOTS.map((slot) => ({
				text: slot !== open ? pausedText(pause, t) : t(isSoldOut ? `soldOutNow_${open}` : `onSaleNow_${open}`),
				isSoldOut: slot === open && isSoldOut,
			})),
			until: isSoldOut ? back : null,
		};
	}
	if (choice === "available") return { parts: [{ text: t("stockNow_available"), isSoldOut: false }], until: null };
	if (choice === "lunch" || choice === "dinner")
		return {
			parts: SERVING_SLOTS.map((slot) => ({
				text: t(slot === choice ? `soldOutNow_${slot}` : `onSaleNow_${slot}`),
				isSoldOut: slot === choice,
			})),
			until: t(`soldOutBack_${choice}`, { at: backAt }),
		};
	return {
		parts: [{ text: t(`soldOutNow_${choice}`), isSoldOut: true }],
		until: choice === "until_back" ? t("soldOutStays") : t("soldOutBack", { at: backAt }),
	};
}
/** 店舗がメニュー全体の提供を停止していることの文 */
export const pausedText = ({ slots }: Pause, t: T): string =>
	slots.length === 2 ? t("pausedNow_both") : t(`pausedNow_${slots[0]}`);
/** 一覧の行での販売状況。選択肢と同じ区分を、1 つの短い文で示す */
export const stockName = (item: Parameters<typeof stockChoiceOf>[0], t: T): string => {
	const choice = stockChoiceOf(item);
	return choice === "available" ? t("stockNow_available") : t(`soldOutNow_${choice}`);
};
/**
 * 販売状況の選択肢に添える、選択した後の結果。現在の状態から変わる内容を示すため、一方の時間帯だけの売り切れでは、
 * もう一方が販売中に戻るのか、販売中のままかを区別する。販売中は、名前だけで結果が分かるため添えない
 */
export function stockResultText(
	choice: StockChoice,
	item: Parameters<typeof releasedSlotOf>[1] & Parameters<typeof servesBoth>[0],
	backAt: string,
	t: T,
): string | undefined {
	if (choice === "available") return undefined;
	if (choice === "until_back") return t("soldOutStays");
	if (choice === "today") return t(servesBoth(item) ? "stockResult_todayBoth" : "stockResult_today", { at: backAt });
	return t(releasedSlotOf(choice, item) ? `stockResult_${choice}Back` : `stockResult_${choice}`, { at: backAt });
}

/**
 * 保存すると、お客様への表示から無くなるもの・変わるものの 1 文。該当が無い場合は null。幅 390 の帯では、価格の削除が重なる場合だけ 2 行になる。
 * 公開の状態が変わる場合は先に示す（影響が最も大きい）。isListed は保存した後にお客様に表示されるか
 */
export function saveEffectText(
	effect: SaveEffect | null,
	{ listing, isListed }: { listing: ListingChange | null; isListed: boolean },
	t: T,
): string | null {
	if (effect?.kind === "erased")
		return t(listing ? `effect_erased_${listing}` : "effect_erased", { list: erasedPrices(effect, t) });
	if (listing) return t(`effect_${listing}`);
	return effect && isListed ? t("effect_limited", { slot: t(`serve_${effect.slot}`) }) : null;
}
/** 削除される価格の名前と金額。元の値が残らないため、金額を省略しない */
function erasedPrices({ lunch, price }: Extract<SaveEffect, { kind: "erased" }>, t: T): string {
	const named = (name: "price" | "priceLunch" | "priceDinner", amount: number) =>
		t("namedPrice", { name: t(name), price: money(amount) });
	return [
		...(lunch === null ? [] : [named("priceLunch", lunch)]),
		...(price === null ? [] : [named(lunch === null ? "price" : "priceDinner", price)]),
	].join(t("moveAnd"));
}

/** 変更した項目を画面に示す名前と順。画面の上からの順と同じにし、変更した欄を探しやすくする */
const FIELD_LABELS = {
	media: "media",
	posts: "snsPosts",
	published: "publishSetting",
	name: "name",
	category: "category",
	slots: "servingSlots",
	price: "price",
	priceTax: "priceTax",
	priceNote: "priceNote",
	description: "description",
	sectionId: "section",
	allergy: "allergy",
	takeoutPrice: "takeoutPrice",
	deliveryPrice: "deliveryPrice",
	alcohol: "alcohol",
	options: "options",
	period: "period",
	serveTime: "serveTime",
	labels: "labels",
	signature: "signature",
	languages: "languages",
} as const satisfies Record<DraftField | "posts", keyof (typeof menuMessages)["ja"]>;
/** 保存していない項目の名前（SaveStatus）。prices は変更した価格の名前 */
export const unsavedNames = (
	fields: readonly (DraftField | "posts")[],
	prices: readonly ("price" | ServingSlot)[],
	t: T,
): string[] =>
	(Object.keys(FIELD_LABELS) as (keyof typeof FIELD_LABELS)[])
		.filter((field) => fields.includes(field))
		.flatMap((field) =>
			field === "price"
				? prices.map((price) => t(price === "price" ? "price" : price === "lunch" ? "priceLunch" : "priceDinner"))
				: t(FIELD_LABELS[field]),
		);
/** 掲載する期間 */
export function periodText({ listedFrom, listedUntil }: Pick<MenuItem, "listedFrom" | "listedUntil">, t: T): string {
	const from = listedFrom && formatDateShort(listedFrom, getLocale());
	const until = listedUntil && formatDateShort(listedUntil, getLocale());
	if (from && until) return t("range_both", { from, until });
	if (from) return t("range_from", { from });
	return until ? t("range_until", { until }) : t("periodAlways");
}
