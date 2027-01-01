import { SERVING_SLOTS, type MenuItem } from "@shared/domain/menu";
import { describe, expect, it } from "vitest";
import {
	changedPricesOf,
	enteredPrices,
	lacksDinnerPrice,
	lunchCheckOf,
	lunchPriceOf,
	optionSlotsOf,
	saveEffectOf,
	savedPrices,
	servesBoth,
	shownPrices,
	stockAfter,
	stockAfterAll,
	stockChoiceOf,
	stockChoicesOf,
	stockMenuOf,
	stockStillOf,
	stockStepsTo,
	withAmount,
	withoutHiddenPrices,
	type EnteredPrices,
} from "./serving";

const of = (servingSlots: MenuItem["servingSlots"], priceAmount: number | null, lunchPriceAmount: number | null) => ({
	servingSlots,
	priceAmount,
	lunchPriceAmount,
});
const entered = (...args: Parameters<typeof of>): EnteredPrices => enteredPrices(of(...args));
/** 終日・ランチとディナー・ランチのみ・ディナーのみ */
const ALL_SLOTS: readonly MenuItem["servingSlots"][] = [[], ["lunch", "dinner"], ["lunch"], ["dinner"]];

describe("提供する時間帯", () => {
	it("終日の料理と、ランチとディナーの料理は、どちらもランチとディナーの両方に提供する", () => {
		expect(ALL_SLOTS.map((servingSlots) => servesBoth({ servingSlots }))).toEqual([true, true, false, false]);
	});
	it("サイズ・追加の時間帯は、両方に提供する料理だけで選択でき、限定しない値は料理の時間帯の名前で示す", () => {
		expect(optionSlotsOf([], null)).toEqual({ value: "all", choices: ["all", "lunch", "dinner"] });
		expect(optionSlotsOf(["lunch", "dinner"], "lunch")).toEqual({
			value: "lunch",
			choices: ["both", "lunch", "dinner"],
		});
		expect(optionSlotsOf(["lunch"], null)).toBeNull();
		expect(optionSlotsOf(["lunch"], "lunch")).toBeNull();
	});
	it("料理を提供しない時間帯のサイズ・追加が残っている場合は、変更できるように選択肢を示す", () => {
		expect(optionSlotsOf(["dinner"], "lunch")).toEqual({ value: "lunch", choices: ["dinner", "lunch"] });
	});
});

describe("店内の価格", () => {
	it("ランチの価格は、ランチとディナーの両方に提供し、ランチの価格を別に登録した料理だけに表示する", () => {
		expect(shownPrices(of([], 680, 580))).toEqual({ amount: 680, lunch: 580 });
		expect(shownPrices(of([], 680, null))).toEqual({ amount: 680, lunch: null });
	});
	it("ランチのみ・ディナーのみの料理は、その時間帯の価格を 1 つだけ表示する", () => {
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
					// ディナーと同じランチの価格は、別の価格として保存しない
					const expected = shown.lunch === shown.amount ? { ...shown, lunch: null } : shown;
					expect([servingSlots, price, lunch, after]).toEqual([servingSlots, price, lunch, expected]);
				}
	});
	it("ディナーの価格が無い料理をランチだけに変更しても、入力したランチの価格を保存する", () => {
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
	it("ランチだけの料理の価格を変更しても、別に登録したディナーの価格は残る。ディナーだけの料理でも、ランチの価格は残る", () => {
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
	it("ランチの価格がディナーの価格と同じ場合は、ランチの価格を別に保存しない。0 円のランチの価格は保存する", () => {
		expect(savedPrices(entered([], 680, 680))).toEqual({ priceAmount: 680, lunchPriceAmount: null });
		expect(savedPrices(entered([], 680, 0))).toEqual({ priceAmount: 680, lunchPriceAmount: 0 });
	});
	it("ランチの価格だけを入力した場合は、入力した値を残し、ディナーの価格が無い状態として扱う", () => {
		for (const servingSlots of ALL_SLOTS.slice(0, 2)) {
			const item = entered(servingSlots, null, 580);
			expect(lacksDinnerPrice(item)).toBe(true);
			expect(savedPrices(item)).toEqual({ priceAmount: null, lunchPriceAmount: 580 });
		}
		for (const servingSlots of ALL_SLOTS.slice(2))
			expect(lacksDinnerPrice(entered(servingSlots, null, 580))).toBe(false);
	});
});

describe("新しく登録する料理の価格", () => {
	it("時間帯を変更する前に入力した、表示していない価格を登録しない", () => {
		const saved = (servingSlots: MenuItem["servingSlots"]) =>
			savedPrices(withoutHiddenPrices(entered(servingSlots, 680, 580)));
		expect(saved(["dinner"])).toEqual({ priceAmount: 680, lunchPriceAmount: null });
		expect(saved(["lunch"])).toEqual({ priceAmount: 580, lunchPriceAmount: null });
		expect(saved([])).toEqual({ priceAmount: 680, lunchPriceAmount: 580 });
		expect(saved(["lunch", "dinner"])).toEqual({ priceAmount: 680, lunchPriceAmount: 580 });
	});
	it("どの時間帯でも、表示している価格は変わらない", () => {
		for (const servingSlots of ALL_SLOTS)
			for (const lunch of [null, 0, 580]) {
				const item = entered(servingSlots, 680, lunch);
				expect(shownPrices(withoutHiddenPrices(item))).toEqual(shownPrices(item));
			}
	});
});

describe("保存すると、お客様への表示から無くなるもの", () => {
	const both = of([], 680, 580);
	it("提供しなくなる時間帯を示す。提供する時間帯を増やす変更と、終日とランチとディナーの間の変更では示さない", () => {
		expect(saveEffectOf(both, entered(["lunch"], 680, 580))).toEqual({ kind: "hidden", slot: "dinner" });
		expect(saveEffectOf(both, entered(["dinner"], 680, 580))).toEqual({ kind: "hidden", slot: "lunch" });
		expect(saveEffectOf(both, entered(["lunch", "dinner"], 700, 580))).toBeNull();
		expect(saveEffectOf(of(["dinner"], 680, null), entered([], 680, null))).toBeNull();
	});
	it("ランチのみとディナーのみを入れ替えた場合は、提供しなくなる時間帯だけを示す", () => {
		expect(saveEffectOf(of(["dinner"], 680, null), entered(["lunch"], 680, null))).toEqual({
			kind: "hidden",
			slot: "dinner",
		});
	});
	it("ランチの価格を削除した場合と、空欄にした場合は、削除される価格を示す", () => {
		expect(saveEffectOf(both, entered([], 680, null))).toEqual({ kind: "erased", slot: "lunch", amount: 580 });
		expect(saveEffectOf(both, { ...entered([], 680, 580), lunchPriceAmount: null })).toEqual({
			kind: "erased",
			slot: "lunch",
			amount: 580,
		});
		// 金額の変更と、ディナーと同じ金額への変更では、価格は無くならない
		expect(saveEffectOf(both, entered([], 680, 600))).toBeNull();
		expect(saveEffectOf(both, entered([], 680, 680))).toBeNull();
		expect(saveEffectOf(both, entered([], 580, null))).toBeNull();
	});
	it("ランチのみの料理の価格を空欄にすると、表示していないディナーの価格も削除されることを示す", () => {
		const saved = of(["lunch"], 680, 580);
		const cleared = { ...enteredPrices(saved), ...withAmount(enteredPrices(saved), null) };
		expect(savedPrices(cleared)).toEqual({ priceAmount: null, lunchPriceAmount: null });
		expect(saveEffectOf(saved, cleared)).toEqual({ kind: "erased", slot: "dinner", amount: 680 });
		// 価格を 1 つだけ登録した料理には、表示していない価格が無い
		const single = of(["lunch"], 680, null);
		expect(saveEffectOf(single, { ...enteredPrices(single), priceAmount: null })).toBeNull();
	});
	it("提供しなくなる時間帯の価格も削除される場合は、元の値が残らない価格だけを示す", () => {
		const cleared = { ...entered(["lunch"], 680, 580), lunchPriceAmount: null };
		expect(saveEffectOf(both, cleared)).toEqual({ kind: "erased", slot: "dinner", amount: 680 });
	});
});

describe("変更した価格の名前", () => {
	it("ランチの価格を別に登録する料理では、どちらの価格かを区別する", () => {
		const both = of([], 680, 580);
		expect(changedPricesOf(both, entered([], 680, 600))).toEqual(["lunch"]);
		expect(changedPricesOf(both, entered([], 700, 580))).toEqual(["dinner"]);
		expect(changedPricesOf(both, entered([], 700, 600))).toEqual(["lunch", "dinner"]);
		expect(changedPricesOf(both, entered([], 680, null))).toEqual(["lunch"]);
		expect(changedPricesOf(of([], 680, null), entered([], 680, 580))).toEqual(["lunch"]);
	});
	it("価格が 1 つの料理では、区別しない", () => {
		expect(changedPricesOf(of([], 680, null), entered([], 700, null))).toEqual(["price"]);
		expect(changedPricesOf(of(["lunch"], 680, 580), entered(["lunch"], 680, 600))).toEqual(["price"]);
	});
});

describe("ランチの価格の確認", () => {
	it("ディナーだけの料理をランチにも提供するとき、以前のランチの価格が残っていれば確認する", () => {
		const saved = of(["dinner"], 680, 580);
		expect(lunchCheckOf(saved, of([], 680, 580))).toBe("left");
		expect(lunchCheckOf(saved, of(["lunch", "dinner"], 680, 580))).toBe("left");
		expect(lunchCheckOf(saved, of(["lunch"], 680, 580))).toBe("left");
		expect(lunchCheckOf(saved, of(["dinner"], 700, 580))).toBeNull();
	});
	it("残っているランチの価格を入力し直した場合と、もともとランチに提供している場合は確認しない", () => {
		expect(lunchCheckOf(of(["dinner"], 680, 580), of([], 680, 600))).toBeNull();
		expect(lunchCheckOf(of([], 680, 580), of([], 700, 580))).toBeNull();
		expect(lunchCheckOf(of([], 680, 580), of(["lunch"], 680, 580))).toBeNull();
	});
	it("ランチの価格を 0 円に変更した場合は確認する。保存済みの 0 円では確認しない", () => {
		expect(lunchCheckOf(of([], 680, null), of([], 680, 0))).toBe("zero");
		expect(lunchCheckOf(null, of([], 680, 0))).toBe("zero");
		expect(lunchCheckOf(of([], 680, 0), of([], 700, 0))).toBeNull();
		expect(lunchCheckOf(of([], 680, null), of(["dinner"], 680, 0))).toBeNull();
	});
	it("価格を 1 つだけ登録した、ランチのみの料理でも、0 円に変更した場合は確認する", () => {
		expect(lunchCheckOf(of(["lunch"], 680, null), of(["lunch"], 0, null))).toBe("zero");
		expect(lunchCheckOf(null, of(["lunch"], 0, null))).toBe("zero");
		expect(lunchCheckOf(of(["lunch"], 0, null), of(["lunch"], 0, null))).toBeNull();
		expect(lunchCheckOf(of(["dinner"], 680, null), of(["dinner"], 0, null))).toBeNull();
	});
	it("確認の対象は、画面に表示しているランチの価格とする", () => {
		expect(lunchPriceOf(of([], 680, 580))).toBe(580);
		expect(lunchPriceOf(of(["lunch"], 680, 580))).toBe(580);
		expect(lunchPriceOf(of(["lunch"], 680, null))).toBe(680);
		expect([lunchPriceOf(of([], 680, null)), lunchPriceOf(of(["dinner"], 680, 580))]).toEqual([null, null]);
	});
});

describe("売り切れ", () => {
	const item = { servingSlots: [], stock: "available", soldOutSlots: [] } as const;
	/** 選択肢の 5 つの状態 */
	const states = stockChoicesOf(item).map((choice) => ({
		...item,
		...stockAfterAll(item, stockStepsTo(choice, item)),
	}));

	it("ランチだけ・ディナーだけの売り切れは、ランチとディナーの両方に提供する料理だけで選択できる", () => {
		expect(stockChoicesOf(item)).toEqual(["available", "today", "lunch", "dinner", "until_back"]);
		for (const slot of SERVING_SLOTS)
			expect(stockChoicesOf({ servingSlots: [slot] })).toEqual(["available", "today", "until_back"]);
	});
	it("入力中の時間帯を保存すると選択できる操作を、保存の前から区別して示す", () => {
		const choices = (saved: MenuItem["servingSlots"], now: MenuItem["servingSlots"]) =>
			stockMenuOf({ servingSlots: saved }, { servingSlots: now }).map(({ choice, needsSave }) =>
				needsSave ? `${choice}*` : choice,
			);
		expect(choices([], [])).toEqual(["available", "today", "lunch", "dinner", "until_back"]);
		expect(choices(["dinner"], ["dinner"])).toEqual(["available", "today", "until_back"]);
		expect(choices(["dinner"], [])).toEqual(["available", "today", "lunch*", "dinner*", "until_back"]);
		// 販売状況は保存済みの内容に対する操作のため、入力中の変更では選択肢を減らさない
		expect(choices([], ["dinner"])).toEqual(["available", "today", "lunch", "dinner", "until_back"]);
	});
	it("ランチだけの売り切れは、ディナーを販売中のままとする", () => {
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
	it("ランチだけからディナーだけへの変更は、ディナーを売り切れにしてから、ランチを販売中に戻す", () => {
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
	it("変更できなかった後の状態は、一方の時間帯だけの売り切れを区別する。状態が異なる料理が混ざる場合は示さない", () => {
		expect(states.map((state) => stockStillOf([state]))).toEqual([
			"available",
			"soldOut",
			"lunch",
			"dinner",
			"soldOut",
		]);
		expect(stockStillOf([states[1], states[4]])).toBe("soldOut");
		expect(stockStillOf([states[0], states[2]])).toBe("mixed");
	});
});
