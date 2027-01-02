import type { DishCardSummary, RestaurantDishes } from "@shared/contracts/dishes";
import type { GuestDish, GuestPrice } from "@shared/domain/dishCards";
import { bookingFormat } from "@/features/booking/lib/format";
import { countDishes, filterDishes, priceLines, shortNote } from "@/features/restaurant/lib/dishes";
import i18n from "@/lib/i18n";

beforeEach(() => {
	i18n.locale = "ja-JP";
});

const card = (id: string, servingSlots: DishCardSummary["servingSlots"] = [], isDrink = false) =>
	({ id, servingSlots, isDrink }) as unknown as DishCardSummary;
const dish = (id: string, servingSlots: GuestDish["servingSlots"] = [], isDrink = false) =>
	({ id, servingSlots, isDrink }) as unknown as GuestDish;
const DISHES: RestaurantDishes = {
	cards: [card("夜の鍋", ["dinner"]), card("昼の定食", ["lunch"]), card("投稿"), card("ビール", [], true)],
	priceList: [
		{ id: "a", name: "おつまみ", dishes: [dish("枝豆", ["dinner"])] },
		{ id: "b", name: "飲み物", dishes: [dish("ハイボール", [], true)] },
	],
	filters: ["lunch", "dinner", "drink"],
};
const shown = (filter: Parameters<typeof filterDishes>[1]) => {
	const { cards, priceList } = filterDishes(DISHES, filter);
	return [cards.map(({ id }) => id), priceList.map(({ name, dishes }) => [name, ...dishes.map(({ id }) => id)])];
};

describe("この店の料理の絞り込み", () => {
	it("並び順は API の順のまま。1 品も残らない見出しは出さない", () => {
		expect(shown(null)).toEqual([
			["夜の鍋", "昼の定食", "投稿", "ビール"],
			[
				["おつまみ", "枝豆"],
				["飲み物", "ハイボール"],
			],
		]);
		expect(shown("lunch")).toEqual([["昼の定食", "投稿", "ビール"], [["飲み物", "ハイボール"]]]);
		expect(shown("drink")).toEqual([["ビール"], [["飲み物", "ハイボール"]]]);
	});

	it("品数は、写真のある料理と価格の一覧の合計", () => {
		expect(countDishes(DISHES)).toBe(6);
	});
});

describe("料理の価格", () => {
	const format = bookingFormat("ja-JP");
	const price = (o: Partial<GuestPrice>): GuestPrice => ({
		amount: 780,
		lunch: null,
		currency: "JPY",
		isFrom: false,
		note: null,
		...o,
	});

	it("昼と夜で異なる料理だけ、2 行にして時間帯を付ける", () => {
		expect(priceLines(price({}), format)).toEqual([{ slot: null, amount: "￥780" }]);
		expect(priceLines(price({ lunch: { amount: 650, isFrom: true } }), format)).toEqual([
			{ slot: "ランチ", amount: "￥650〜" },
			{ slot: "ディナー", amount: "￥780" },
		]);
	});

	it("サイズ違いは «〜» を付ける。金額が無い料理では行を作らない", () => {
		expect(priceLines(price({ isFrom: true }), format)).toEqual([{ slot: null, amount: "￥780〜" }]);
		expect(priceLines(price({ amount: null, note: "時価" }), format)).toEqual([]);
	});

	it("小数のある通貨は、最小単位の額を直して書く", () => {
		expect(priceLines(price({ amount: 1250, currency: "USD" }), format)[0].amount).toContain("12.50");
	});

	it("長い条件は «条件あり» にする", () => {
		expect(shortNote("1人前（2人前から）")).toBe("1人前（2人前から）");
		expect(shortNote("2人前から・前日までの予約")).toBe("条件あり");
	});
});
