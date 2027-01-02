import type { DishCardSummary, RestaurantDishes } from "@shared/contracts/dishes";
import type { GuestDish, GuestPrice } from "@shared/domain/dishCards";
import type { MenuOption } from "@shared/domain/menu";
import { bookingFormat } from "@/features/booking/lib/format";
import {
	additionLine,
	countDishes,
	filterDishes,
	priceLines,
	servingText,
	shortNote,
	sizeLines,
	soldOutText,
} from "@/features/restaurant/lib/dishes";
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

describe("料理の詳しい内容", () => {
	const format = bookingFormat("ja-JP");
	const option = (kind: MenuOption["kind"], priceDelta: number, servingSlot: MenuOption["servingSlot"] = null) => ({
		kind,
		name: `${kind}${priceDelta}`,
		priceDelta,
		servingSlot,
	});
	const [small, regular, large] = [option("size", -130), option("size", 0), option("size", 400, "dinner")];
	/** 並は昼 780・夜 910。一覧の価格は、最も低い小の価格になる（shared/domain/dishCards.ts の toGuestDish） */
	const karaage = {
		price: { amount: 780, lunch: { amount: 650, isFrom: true }, currency: "JPY", isFrom: true, note: null },
		options: [small, regular, large],
		servingSlots: [],
	};

	it("サイズは、差額ではなくサイズごとの価格で書く。昼と夜で異なる場合は両方", () => {
		expect(sizeLines(small, karaage, format)).toEqual([
			{ slot: "ランチ", amount: "￥650" },
			{ slot: "ディナー", amount: "￥780" },
		]);
		expect(sizeLines(regular, karaage, format)).toEqual([
			{ slot: "ランチ", amount: "￥780" },
			{ slot: "ディナー", amount: "￥910" },
		]);
		expect(sizeLines(large, karaage, format)).toEqual([{ slot: "ディナー", amount: "￥1,310" }]);
	});

	it("昼と夜が同じ価格のサイズは 1 行。料理の価格が無い場合は、差額だけを書く", () => {
		const price = { ...karaage.price, lunch: null };
		expect(sizeLines(regular, { ...karaage, options: [small, regular], price }, format)).toEqual([
			{ slot: null, amount: "￥910" },
		]);
		expect(sizeLines(small, { ...karaage, price: { ...price, amount: null } }, format)).toEqual([
			{ slot: null, amount: "\u200E−￥130" },
		]);
	});

	it("追加は差額で書く。0 円は «追加料金なし»。昼だけの料理では時間帯を繰り返さない", () => {
		expect(additionLine(option("addition", 110), karaage, format)).toEqual({ slot: null, amount: "\u200E+￥110" });
		expect(additionLine(option("addition", 0), karaage, format).amount).toBe("追加料金なし");
		expect(additionLine(option("addition", 250, "lunch"), karaage, format).slot).toBe("ランチ");
		expect(
			additionLine(option("addition", 250, "lunch"), { ...karaage, servingSlots: ["lunch"] }, format).slot,
		).toBeNull();
	});

	it("提供の時間帯は、時間帯の名称と時刻。終日の料理では書かない", () => {
		const serving = (o: Partial<GuestDish>) =>
			servingText({ servingSlots: [], serveFromMinute: null, serveUntilMinute: null, ...o } as GuestDish, format);
		expect(serving({})).toBeNull();
		expect(serving({ servingSlots: ["lunch"] })).toBe("ランチ");
		expect(serving({ serveFromMinute: 1020, serveUntilMinute: 1500 })).toBe("17:00 – 翌1:00");
		expect(serving({ servingSlots: ["lunch"], serveFromMinute: 690, serveUntilMinute: 840 })).toBe(
			"ランチ\n11:30 – 14:00",
		);
	});

	it("一方の時間帯だけの売り切れは、その時間帯を書く", () => {
		expect(soldOutText({ isSoldOut: false, soldOutSlots: [] })).toBeNull();
		expect(soldOutText({ isSoldOut: false, soldOutSlots: ["lunch"] })).toBe("本日のランチは売り切れました");
		expect(soldOutText({ isSoldOut: true, soldOutSlots: ["lunch", "dinner"] })).toBe("売り切れ");
	});
});
