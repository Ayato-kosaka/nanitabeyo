import type { RestaurantDishes } from "@shared/contracts/dishes";
import { type DishFilter, type GuestPrice, matchesFilter } from "@shared/domain/dishCards";
import type { BookingFormat } from "@/features/booking/lib/format";
import i18n from "@/lib/i18n";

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
		{ slot: i18n.t("Restaurant.detail.dishes.filter.lunch"), amount: text(lunch.amount, lunch.isFrom) },
		{ slot: i18n.t("Restaurant.detail.dishes.filter.dinner"), amount: text(amount, isFrom) },
	];
}

/** 一覧の 1 枚に収まる条件の長さ。これより長い条件は「条件あり」とし、全文は料理を開いた後に示す */
const NOTE_MAX = 12;
export const shortNote = (note: string): string =>
	[...note].length <= NOTE_MAX ? note : i18n.t("Restaurant.detail.dishes.hasCondition");
