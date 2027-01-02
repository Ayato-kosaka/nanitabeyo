import type { RestaurantDishes } from "@shared/contracts/dishes";
import {
	type DishFilter,
	type GuestDish,
	type GuestPrice,
	matchesFilter,
	type MediaOrigin,
} from "@shared/domain/dishCards";
import { type MenuOption, servedSlots, type ServingSlot } from "@shared/domain/menu";
import type { BookingFormat } from "@/features/booking/lib/format";
import i18n from "@/lib/i18n";

const slotName = (slot: ServingSlot): string => i18n.t(`Restaurant.detail.dishes.filter.${slot}`);

/** 選んだ絞り込みで表示する料理。規則は API と同じ関数（@shared/domain/dishCards）に従う */
export function filterDishes(
	{ cards, priceList }: RestaurantDishes,
	filter: DishFilter | null,
): Pick<RestaurantDishes, "cards" | "priceList"> {
	if (filter === null) return { cards, priceList };
	return {
		cards: cards.filter((card) => matchesFilter(card, filter)),
		priceList: priceList
			.map((section) => ({ ...section, dishes: section.dishes.filter((dish) => matchesFilter(dish, filter)) }))
			.filter(({ dishes }) => dishes.length > 0),
	};
}

/** 写真のある料理と「価格の一覧」の合計 */
export const countDishes = ({ cards, priceList }: RestaurantDishes): number =>
	priceList.reduce((sum, { dishes }) => sum + dishes.length, cards.length);

/** 価格の 1 行。昼と夜で価格が異なる料理だけ、時間帯の名称が付く */
export type PriceLine = { slot: string | null; amount: string };

/** 税込の価格。昼と夜で異なる場合は 2 行、金額が無い場合は空 */
export function priceLines(
	{ amount, isFrom, lunch, currency }: GuestPrice,
	{ money }: Pick<BookingFormat, "money">,
): PriceLine[] {
	const text = (value: number, hasMore: boolean) => {
		const price = money(value, currency);
		return hasMore ? i18n.t("Restaurant.detail.dishes.from", { price }) : price;
	};
	if (amount === null) return [];
	if (!lunch) return [{ slot: null, amount: text(amount, isFrom) }];
	return [
		{ slot: slotName("lunch"), amount: text(lunch.amount, lunch.isFrom) },
		{ slot: slotName("dinner"), amount: text(amount, isFrom) },
	];
}

/** 一覧の 1 枚に収まる条件の長さ。これより長い条件は「条件あり」とし、全文は料理を開いた後に示す */
const NOTE_MAX = 12;
export const shortNote = (note: string): string =>
	[...note].length <= NOTE_MAX ? note : i18n.t("Restaurant.detail.dishes.hasCondition");

/** 写真・動画の出所。お客様の投稿には何も付けない */
export const originText = (origin: MediaOrigin): string | null =>
	origin === "guest" ? null : i18n.t(`Restaurant.detail.dishes.origin.${origin}`);

type Dish = Pick<GuestDish, "price" | "options" | "servingSlots">;

/**
 * サイズごとの税込の価格。
 *
 * 【設計】料理の価格は最も低いサイズの価格（@shared/domain/dishCards の `toGuestDish`）のため、差額をそのまま示すと、
 * どの価格との差か分からない。最も低い価格から、サイズごとの価格に戻して示す。
 */
export function sizeLines(
	size: MenuOption,
	{ price, options, servingSlots }: Dish,
	format: Pick<BookingFormat, "money">,
): PriceLine[] {
	const amountIn = (slot: ServingSlot): number | null => {
		const lowest = slot === "lunch" && price.lunch ? price.lunch.amount : price.amount;
		if (lowest === null) return null;
		const deltas = options
			.filter(({ kind, servingSlot }) => kind === "size" && (servingSlot === null || servingSlot === slot))
			.map(({ priceDelta }) => priceDelta);
		return lowest - Math.min(0, ...deltas) + size.priceDelta;
	};
	const served = servedSlots(servingSlots);
	const shown = served.filter((slot) => size.servingSlot === null || size.servingSlot === slot);
	const amounts = shown.map(amountIn);
	// 料理の価格が未登録の場合は、差額だけを示す
	if (amounts.length === 0 || amounts.some((amount) => amount === null))
		return [additionLine(size, { price, servingSlots }, format)];
	const isSame = shown.length === served.length && amounts.every((amount) => amount === amounts[0]);
	return (isSame ? shown.slice(0, 1) : shown).map((slot, index) => ({
		slot: isSame ? null : slotName(slot),
		amount: format.money(amounts[index] as number, price.currency),
	}));
}

/** 右から左へ書く文の中でも、符号を金額の左に置く（+¥250 が ¥250+ と表示されることを防ぐ） */
const LEFT_TO_RIGHT_MARK = "\u200E";

/** 追加の差額（税込）。選べる時間帯が限られる場合だけ、時間帯の名称を付ける */
export function additionLine(
	{ priceDelta, servingSlot }: MenuOption,
	{ price, servingSlots }: Pick<Dish, "price" | "servingSlots">,
	{ money }: Pick<BookingFormat, "money">,
): PriceLine {
	return {
		slot: servingSlot !== null && servedSlots(servingSlots).length > 1 ? slotName(servingSlot) : null,
		amount:
			priceDelta === 0
				? i18n.t("Restaurant.detail.dishes.noExtraCharge")
				: `${LEFT_TO_RIGHT_MARK}${priceDelta > 0 ? "+" : "−"}${money(Math.abs(priceDelta), price.currency)}`,
	};
}

/** 提供の時間帯と時刻。終日の料理では null */
export function servingText(
	{ servingSlots, serveFromMinute, serveUntilMinute }: GuestDish,
	{ clock }: Pick<BookingFormat, "clock">,
): string | null {
	const hours =
		serveFromMinute !== null && serveUntilMinute !== null
			? `${clock(serveFromMinute)} – ${clock(serveUntilMinute)}`
			: null;
	const slots =
		servingSlots.length > 0 ? servedSlots(servingSlots).map(slotName).join(i18n.t("Booking.listSeparator")) : null;
	// 1 行にすると、幅の狭い画面で開始と終了の時刻の間が改行される
	return [slots, hours].filter(Boolean).join("\n") || null;
}

/** 売り切れの文。昼だけの売り切れでは、夜に提供することが分かるように時間帯を示す */
export function soldOutText({ isSoldOut, soldOutSlots }: Pick<GuestDish, "isSoldOut" | "soldOutSlots">): string | null {
	if (isSoldOut) return i18n.t("Restaurant.detail.dishes.soldOut");
	return soldOutSlots.length > 0
		? soldOutSlots.map((slot) => i18n.t(`Restaurant.detail.dishes.soldOutToday.${slot}`)).join("\n")
		: null;
}

/** アレルギーの品目の名称。一覧に無い値も、落とさずそのまま表示する */
export const allergenNames = (codes: readonly string[]): string =>
	codes
		.map((code) => i18n.t(`Restaurant.detail.menu.allergens.${code}`, { defaultValue: code }))
		.join(i18n.t("Booking.listSeparator"));
