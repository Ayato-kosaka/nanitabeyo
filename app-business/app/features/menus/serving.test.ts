import { SERVING_SLOTS, type MenuItem } from "@shared/domain/menu";
import { describe, expect, it } from "vitest";
import {
	lunchCheckOf,
	savedPrices,
	SERVE_CHOICES,
	serveChoiceOf,
	shownPrices,
	slotsFor,
	stockAfter,
	stockAfterAll,
	stockChoiceOf,
	stockChoicesOf,
	stockStepsTo,
	withAmount,
} from "./serving";

const of = (servingSlots: MenuItem["servingSlots"], priceAmount: number | null, lunchPriceAmount: number | null) => ({
	servingSlots,
	priceAmount,
	lunchPriceAmount,
});

describe("提供する時間帯", () => {
	it("時間帯の指定が無い料理と、昼と夜の両方を指定した料理は、どちらも «昼と夜» とする", () => {
		expect([[], ["lunch", "dinner"], ["lunch"], ["dinner"]].map((servingSlots) => serveChoiceOf({ servingSlots } as never)))
			.toEqual(["both", "both", "lunch", "dinner"]); // prettier-ignore
	});
	it("選択した時間帯の値は、同じ選択肢に戻る", () => {
		const saved = { servingSlots: ["lunch"] as const };
		for (const choice of SERVE_CHOICES) expect(serveChoiceOf({ servingSlots: slotsFor(choice, saved) })).toBe(choice);
	});
	it("選択し直して «昼と夜» に戻した場合は、保存済みの値を変えない", () => {
		expect(slotsFor("both", { servingSlots: ["lunch", "dinner"] })).toEqual(["lunch", "dinner"]);
		expect(slotsFor("both", { servingSlots: ["dinner"] })).toEqual([]);
	});
});

describe("店内の価格", () => {
	it("昼の価格は、昼と夜の両方に提供し、昼の価格を別に登録した料理だけに表示する", () => {
		expect(shownPrices(of([], 680, 580))).toEqual({ amount: 680, lunch: 580 });
		expect(shownPrices(of([], 680, null))).toEqual({ amount: 680, lunch: null });
	});
	it("昼だけ・夜だけの料理は、その時間帯の価格を 1 つだけ表示する", () => {
		expect(shownPrices(of(["lunch"], 680, 580))).toEqual({ amount: 580, lunch: null });
		expect(shownPrices(of(["lunch"], 680, null))).toEqual({ amount: 680, lunch: null });
		expect(shownPrices(of(["dinner"], 680, 580))).toEqual({ amount: 680, lunch: null });
	});
	it("表示した価格を変更すると、その料理の表示する価格が変わる", () => {
		for (const slots of [[], ["lunch"], ["dinner"]] as MenuItem["servingSlots"][]) {
			const item = of(slots, 680, 580);
			expect(shownPrices({ ...item, ...withAmount(item, 700) }).amount).toBe(700);
		}
	});
	it("夜だけの料理の価格を変更しても、以前の昼の価格は残る", () => {
		expect(withAmount(of(["dinner"], 680, 580), 700)).toEqual({ priceAmount: 700, lunchPriceAmount: 580 });
	});
	it("昼の価格が通常の価格と同じ場合と、通常の価格が無い場合は、昼の価格を保存しない", () => {
		expect(savedPrices({ priceAmount: 680, lunchPriceAmount: 680 })).toEqual({
			priceAmount: 680,
			lunchPriceAmount: null,
		});
		expect(savedPrices({ priceAmount: null, lunchPriceAmount: 580 })).toEqual({
			priceAmount: null,
			lunchPriceAmount: null,
		});
		expect(savedPrices({ priceAmount: 680, lunchPriceAmount: 0 })).toEqual({ priceAmount: 680, lunchPriceAmount: 0 });
	});
});

describe("昼の価格の確認", () => {
	it("夜だけの料理を昼にも提供するとき、以前の昼の価格が残っていれば確認する", () => {
		const saved = of(["dinner"], 680, 580);
		expect(lunchCheckOf(saved, of([], 680, 580))).toBe("left");
		expect(lunchCheckOf(saved, of(["lunch"], 680, 580))).toBe("left");
		expect(lunchCheckOf(saved, of(["dinner"], 700, 580))).toBeNull();
	});
	it("残っている昼の価格を入力し直した場合と、もともと昼に提供している場合は確認しない", () => {
		expect(lunchCheckOf(of(["dinner"], 680, 580), of([], 680, 600))).toBeNull();
		expect(lunchCheckOf(of([], 680, 580), of([], 700, 580))).toBeNull();
		expect(lunchCheckOf(of([], 680, 580), of(["lunch"], 680, 580))).toBeNull();
	});
	it("昼の価格を 0 円に変更した場合は確認する。保存済みの 0 円では確認しない", () => {
		expect(lunchCheckOf(of([], 680, null), of([], 680, 0))).toBe("zero");
		expect(lunchCheckOf(null, of([], 680, 0))).toBe("zero");
		expect(lunchCheckOf(of([], 680, 0), of([], 700, 0))).toBeNull();
		expect(lunchCheckOf(of([], 680, null), of(["dinner"], 680, 0))).toBeNull();
	});
});

describe("売り切れ", () => {
	const item = { servingSlots: [], stock: "available", soldOutSlots: [] } as const;
	/** 選択肢の 5 つの状態 */
	const states = stockChoicesOf(item).map((choice) => ({
		...item,
		...stockAfterAll(item, stockStepsTo(choice, item)),
	}));

	it("昼だけ・夜だけの売り切れは、昼と夜の両方に提供する料理だけで選択できる", () => {
		expect(stockChoicesOf(item)).toEqual(["available", "today", "lunch", "dinner", "until_back"]);
		for (const slot of SERVING_SLOTS)
			expect(stockChoicesOf({ servingSlots: [slot] })).toEqual(["available", "today", "until_back"]);
	});
	it("昼だけの売り切れは、夜を販売中のままとする", () => {
		expect(states.map(({ stock, soldOutSlots }) => [stock, soldOutSlots])).toEqual([
			["available", []],
			["today", ["lunch", "dinner"]],
			["available", ["lunch"]],
			["available", ["dinner"]],
			["until_back", []],
		]);
	});
	it("どの状態からでも、選択した販売状況になる。«元に戻す» では、変更前の状態に戻る", () => {
		for (const before of states)
			for (const choice of stockChoicesOf(item)) {
				const after = { ...item, ...stockAfterAll(before, stockStepsTo(choice, before)) };
				expect([stockChoiceOf(before), choice, stockChoiceOf(after)]).toEqual([stockChoiceOf(before), choice, choice]);
				expect(stockAfterAll(after, stockStepsTo(stockChoiceOf(before), after))).toEqual({
					stock: before.stock,
					soldOutSlots: before.soldOutSlots,
				});
			}
	});
	it("片方の時間帯だけを提供する料理は、本日売り切れにすると、その時間帯が売り切れになる", () => {
		const lunchOnly = { ...item, servingSlots: ["lunch"] as const };
		expect(stockAfter(lunchOnly, { state: "today", slot: null })).toEqual({ stock: "today", soldOutSlots: ["lunch"] });
	});
});
