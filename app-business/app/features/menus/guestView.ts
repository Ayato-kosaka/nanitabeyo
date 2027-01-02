/** #2246 お客様への表示を、入力途中の値から作る。価格と名前の規則は shared/domain/dishCards.ts が正本 */
import type { Translate } from "../../lib/i18n";
import type { GuestDish, GuestPrice } from "@shared/domain/dishCards";
import { toGuestDish } from "@shared/domain/dishCards";
import type { MenuItem, ServingSlot, TaxToday } from "@shared/domain/menu";
import { priceDeltaOf, type ItemDraft } from "./itemDraft";
import type { menuMessages } from "./messages";
import { pauseOf, savedPrices } from "./serving";
import { money } from "./text";

type T = Translate<keyof (typeof menuMessages)["ja"]>;

/** 補足がこの長さを超える場合は、1 枚の中では «条件あり» とする */
const MAX_NOTE = 12;

export function guestDishOf(
	draft: ItemDraft,
	{
		tax,
		item,
		language,
		pausedSlots = [],
	}: {
		tax: TaxToday;
		/** 登録済みの料理 */
		item: MenuItem | null;
		language: string;
		/** メニュー全体の提供を停止している時間帯。この時間帯の価格は、お客様に表示されない */
		pausedSlots?: readonly ServingSlot[];
	},
): GuestDish {
	const { media: _media, hasLunchPrice: _has, options, priceNote, description, ...values } = draft;
	return toGuestDish(
		{
			...values,
			...savedPrices(draft),
			id: item?.id ?? "",
			description: description.trim() || null,
			priceNote: priceNote.trim() || null,
			priceCurrency: item?.priceCurrency ?? "JPY",
			media: [],
			allergenCheckedMs: null,
			stock: item?.stock ?? "available",
			soldOutSlots: item?.soldOutSlots ?? [],
			options: options
				.filter((option) => option.name.trim() !== "")
				.map((option) => ({ ...option, priceDelta: priceDeltaOf(option) })),
			sortOrder: 0,
			lockNo: 0,
			dishCategory: draft.dishCategory ?? { id: "", name: "" },
		},
		// すべての時間帯が停止中の料理は、お客様に表示されない。見本には登録した内容を示し、理由を見本の上に書く
		{ tax, language, pausedSlots: pauseOf(draft, pausedSlots).isWhole ? [] : pausedSlots },
	);
}

/**
 * お客様に表示する価格。ランチとディナーで異なる料理は、両方を並べる。
 * ディナーの価格が無い状態は入力の途中だけで、保存できない（lacksDinnerPrice）。入力していない価格は表示しない
 */
export const priceTexts = (price: GuestPrice, t: T): string[] => priceRows(price, t).map(({ text }) => text);
/** priceTexts の各行と、金額の行か（税込の表示は、金額の行だけに付ける） */
export function priceRows(price: GuestPrice, t: T): { text: string; hasAmount: boolean }[] {
	const { amount, lunch, note } = price;
	const whole = { text: priceText(price, t), hasAmount: amount !== null };
	if (!lunch) return [whole];
	return [
		{ text: t("previewLunch", { price: priceText({ ...price, ...lunch }, t) }), hasAmount: true },
		...(amount === null && !note ? [] : [{ ...whole, text: t("previewDinner", { price: whole.text }) }]),
	];
}
/** 1 枚の中の価格。金額が無ければ補足（時価など）、それも無ければ店舗への確認を案内する */
export function priceText({ amount, currency, isFrom, note }: GuestPrice, t: T): string {
	if (amount !== null) return isFrom ? t("previewFrom", { price: money(amount, currency) }) : money(amount, currency);
	if (!note) return t("previewAskPrice");
	return note.length > MAX_NOTE ? t("previewConditions") : note;
}
