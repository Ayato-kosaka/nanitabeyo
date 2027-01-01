import { SERVING_SLOTS, type MenuItem } from "@shared/domain/menu";
import { describe, expect, it } from "vitest";
import {
	enteredPrices,
	lacksDinnerPrice,
	lunchCheckOf,
	savedPrices,
	servesBoth,
	shownPrices,
	stockAfter,
	stockAfterAll,
	stockChoiceOf,
	stockChoicesOf,
	stockStepsTo,
	withAmount,
	type EnteredPrices,
} from "./serving";

const of = (servingSlots: MenuItem["servingSlots"], priceAmount: number | null, lunchPriceAmount: number | null) => ({
	servingSlots,
	priceAmount,
	lunchPriceAmount,
});
const entered = (...args: Parameters<typeof of>): EnteredPrices => enteredPrices(of(...args));
/** 終日・昼と夜・昼だけ・夜だけ */
const ALL_SLOTS: readonly MenuItem["servingSlots"][] = [[], ["lunch", "dinner"], ["lunch"], ["dinner"]];

describe("提供する時間帯", () => {
	it("終日の料理と、昼と夜の料理は、どちらも昼と夜の両方に提供する", () => {
		expect(ALL_SLOTS.map((servingSlots) => servesBoth({ servingSlots }))).toEqual([true, true, false, false]);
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
	it("どの時間帯でも、表示している価格と、保存した後に表示する価格が一致する", () => {
		for (const servingSlots of ALL_SLOTS)
			for (const price of [null, 0, 680])
				for (const lunch of [null, 0, 580, 680]) {
					const item = entered(servingSlots, price, lunch);
					if (lacksDinnerPrice(item)) continue;
					const shown = shownPrices(item);
					const after = shownPrices({ servingSlots, ...savedPrices(item) });
					// 夜と同じ昼の価格は、別の価格として保存しない
					const expected = shown.lunch === shown.amount ? { ...shown, lunch: null } : shown;
					expect([servingSlots, price, lunch, after]).toEqual([servingSlots, price, lunch, expected]);
				}
	});
	it("夜の価格が無い料理を昼だけに変更しても、入力した昼の価格を保存する", () => {
		expect(savedPrices(entered(["lunch"], null, 580))).toEqual({ priceAmount: 580, lunchPriceAmount: null });
	});
	it("表示している価格を入力し直すと、保存した後もその価格を表示する。空欄にした場合は、価格なしとする", () => {
		for (const servingSlots of ALL_SLOTS)
			for (const lunch of [null, 580])
				for (const amount of [700, 0, null]) {
					const item = entered(servingSlots, 680, lunch);
					const next = { ...item, ...withAmount(item, amount) };
					expect(shownPrices(next).amount).toBe(amount);
					if (!lacksDinnerPrice(next)) expect(shownPrices({ servingSlots, ...savedPrices(next) }).amount).toBe(amount);
				}
	});
	it("昼だけの料理の価格を変更しても、別に登録した夜の価格は残る。夜だけの料理でも、昼の価格は残る", () => {
		const lunchOnly = entered(["lunch"], 680, 580);
		expect(savedPrices({ ...lunchOnly, ...withAmount(lunchOnly, 600) })).toEqual({
			priceAmount: 680,
			lunchPriceAmount: 600,
		});
		const dinnerOnly = entered(["dinner"], 680, 580);
		expect(savedPrices({ ...dinnerOnly, ...withAmount(dinnerOnly, 700) })).toEqual({
			priceAmount: 700,
			lunchPriceAmount: 580,
		});
	});
	it("昼の価格が夜の価格と同じ場合は、昼の価格を別に保存しない。0 円の昼の価格は保存する", () => {
		expect(savedPrices(entered([], 680, 680))).toEqual({ priceAmount: 680, lunchPriceAmount: null });
		expect(savedPrices(entered([], 680, 0))).toEqual({ priceAmount: 680, lunchPriceAmount: 0 });
	});
	it("昼の価格だけを入力した場合は、入力した値を残し、夜の価格が無い状態として扱う", () => {
		for (const servingSlots of ALL_SLOTS.slice(0, 2)) {
			const item = entered(servingSlots, null, 580);
			expect(lacksDinnerPrice(item)).toBe(true);
			expect(savedPrices(item)).toEqual({ priceAmount: null, lunchPriceAmount: 580 });
		}
		for (const servingSlots of ALL_SLOTS.slice(2))
			expect(lacksDinnerPrice(entered(servingSlots, null, 580))).toBe(false);
	});
});

describe("昼の価格の確認", () => {
	it("夜だけの料理を昼にも提供するとき、以前の昼の価格が残っていれば確認する", () => {
		const saved = of(["dinner"], 680, 580);
		expect(lunchCheckOf(saved, of([], 680, 580))).toBe("left");
		expect(lunchCheckOf(saved, of(["lunch", "dinner"], 680, 580))).toBe("left");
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
	it("昼だけから夜だけへの変更は、夜を売り切れにしてから、昼を販売中に戻す", () => {
		const lunchSoldOut = { ...item, soldOutSlots: ["lunch"] as const };
		expect(stockStepsTo("dinner", lunchSoldOut)).toEqual([
			{ state: "today", slot: "dinner" },
			{ state: "available", slot: "lunch" },
		]);
	});
	it("片方の時間帯だけを提供する料理は、本日売り切れにすると、その時間帯が売り切れになる", () => {
		const lunchOnly = { ...item, servingSlots: ["lunch"] as const };
		expect(stockAfter(lunchOnly, { state: "today", slot: null })).toEqual({ stock: "today", soldOutSlots: ["lunch"] });
	});
});
