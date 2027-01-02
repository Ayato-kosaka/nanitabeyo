import { SERVING_SLOTS, type MenuItem } from "@shared/domain/menu";
import { describe, expect, it } from "vitest";
import {
	amountKeyOf,
	changedPricesOf,
	enteredPrices,
	lacksDinnerPrice,
	lunchCheckOf,
	lunchPriceOf,
	optionSlotsOf,
	pauseOf,
	keptPriceOf,
	releasedSlotOf,
	saveEffectOf,
	savedPrices,
	servesBoth,
	shownPriceKeys,
	shownPrices,
	stockAfter,
	stockAfterAll,
	stockChoiceOf,
	stockChoicesOf,
	stockDoneOf,
	stockFailureOf,
	stockStillOf,
	stockStepsTo,
	stockTargetsOf,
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
					const next = { ...item, [amountKeyOf(item)]: amount };
					expect(shownPrices(next).amount).toBe(amount);
					if (!lacksDinnerPrice(next)) expect(shownPrices({ servingSlots, ...savedPrices(next) }).amount).toBe(amount);
				}
	});
	it("ランチだけの料理の価格を変更しても、別に登録したディナーの価格は残る。ディナーだけの料理でも、ランチの価格は残る", () => {
		const lunchOnly = entered(["lunch"], 680, 580);
		expect(savedPrices({ ...lunchOnly, [amountKeyOf(lunchOnly)]: 600 })).toEqual({
			priceAmount: 680,
			lunchPriceAmount: 600,
		});
		const dinnerOnly = entered(["dinner"], 680, 580);
		expect(savedPrices({ ...dinnerOnly, [amountKeyOf(dinnerOnly)]: 700 })).toEqual({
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

describe("保存すると、お客様への表示が変わるもの・無くなる価格", () => {
	const both = of([], 680, 580);
	const clearedOf = (saved: ReturnType<typeof of>) => ({
		...enteredPrices(saved),
		[amountKeyOf(enteredPrices(saved))]: null,
	});
	it("一方の時間帯だけに提供する場合は、その時間帯を示す", () => {
		expect(saveEffectOf(both, entered(["lunch"], 680, 580))).toEqual({ kind: "limited", slot: "lunch" });
		expect(saveEffectOf(both, entered(["dinner"], 680, 580))).toEqual({ kind: "limited", slot: "dinner" });
		expect(saveEffectOf(of(["dinner"], 680, null), entered(["lunch"], 680, null))).toEqual({
			kind: "limited",
			slot: "lunch",
		});
	});
	it("提供しない時間帯に残る価格は、価格を別に登録した料理だけにある。削除する場合は残らない", () => {
		expect(keptPriceOf(entered(["lunch"], 680, 580))).toEqual({ slot: "dinner", amount: 680 });
		expect(keptPriceOf(entered(["dinner"], 680, 580))).toEqual({ slot: "lunch", amount: 580 });
		expect(keptPriceOf(entered([], 680, 580))).toBeNull();
		expect(keptPriceOf(entered(["lunch"], 680, null))).toBeNull();
		expect(keptPriceOf({ ...entered(["lunch"], 680, 580), lunchPriceAmount: null })).toBeNull();
	});
	it("提供する時間帯を増やす変更と、終日とランチとディナーの間の変更では示さない", () => {
		expect(saveEffectOf(both, entered(["lunch", "dinner"], 700, 580))).toBeNull();
		expect(saveEffectOf(of(["dinner"], 680, null), entered([], 680, null))).toBeNull();
	});
	it("ランチの価格を削除した場合と、空欄にした場合は、削除される価格を示す", () => {
		const erased = { kind: "erased", lunch: 580, price: null };
		expect(saveEffectOf(both, entered([], 680, null))).toEqual(erased);
		expect(saveEffectOf(both, { ...entered([], 680, 580), lunchPriceAmount: null })).toEqual(erased);
		expect(saveEffectOf(both, entered([], 700, null))).toEqual(erased);
		// 金額の変更と、ディナーと同じ金額への変更では、価格は無くならない
		expect(saveEffectOf(both, entered([], 680, 600))).toBeNull();
		expect(saveEffectOf(both, entered([], 680, 680))).toBeNull();
		expect(saveEffectOf(both, entered([], 580, null))).toBeNull();
	});
	it("すべての価格が無くなる場合は、表示していない価格を含めて示す", () => {
		const lunchOnly = of(["lunch"], 680, 580);
		expect(savedPrices(clearedOf(lunchOnly))).toEqual({ priceAmount: null, lunchPriceAmount: null });
		expect(saveEffectOf(lunchOnly, clearedOf(lunchOnly))).toEqual({
			kind: "erased",
			lunch: 580,
			price: 680,
		});
		for (const servingSlots of ALL_SLOTS) {
			const single = of(servingSlots, 680, null);
			expect(saveEffectOf(single, clearedOf(single))).toEqual({ kind: "erased", lunch: null, price: 680 });
		}
		// もともと価格が無い料理と、保存できない入力（ランチの価格だけ）では示さない
		expect(saveEffectOf(of([], null, null), entered([], null, null))).toBeNull();
		expect(saveEffectOf(both, entered([], null, 580))).toBeNull();
	});
	it("提供しなくなる時間帯の価格も削除される場合は、元の値が残らない価格の削除を示す", () => {
		const cleared = { ...entered(["lunch"], 680, 580), lunchPriceAmount: null };
		expect(saveEffectOf(both, cleared)).toEqual({ kind: "erased", lunch: 580, price: 680 });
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
	it("登録できない金額を入力したままの価格は、値が保存済みのままでも、どちらの価格かを示す", () => {
		const both = of([], 680, 580);
		expect(changedPricesOf(both, enteredPrices(both), ["lunchPriceAmount"])).toEqual(["lunch"]);
		expect(changedPricesOf(both, entered([], 700, 580), ["lunchPriceAmount"])).toEqual(["lunch", "dinner"]);
		// ランチの価格の欄を追加した直後
		const single = of([], 680, null);
		const added = { ...enteredPrices(single), hasLunchPrice: true };
		expect(changedPricesOf(single, added, ["lunchPriceAmount"])).toEqual(["lunch"]);
		expect(changedPricesOf(single, enteredPrices(single), ["priceAmount"])).toEqual(["price"]);
	});
	it("画面に欄がある価格は、提供する時間帯と、ランチの価格の有無で決まる", () => {
		expect(shownPriceKeys(entered([], 680, 580))).toEqual(["lunchPriceAmount", "priceAmount"]);
		expect(shownPriceKeys(entered(["lunch", "dinner"], 680, null))).toEqual(["priceAmount"]);
		expect(shownPriceKeys(entered(["lunch"], 680, 580))).toEqual(["lunchPriceAmount"]);
		expect(shownPriceKeys(entered(["lunch"], 680, null))).toEqual(["priceAmount"]);
		expect(shownPriceKeys(entered(["dinner"], 680, 580))).toEqual(["priceAmount"]);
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
	const states = stockChoicesOf([item]).map((choice) => ({
		...item,
		...stockAfterAll(item, stockStepsTo(choice, item)),
	}));

	it("ランチだけ・ディナーだけの売り切れは、ランチとディナーの両方に提供する料理だけで選択できる", () => {
		expect(stockChoicesOf([item])).toEqual(["available", "today", "lunch", "dinner", "until_back"]);
		for (const slot of SERVING_SLOTS)
			expect(stockChoicesOf([{ servingSlots: [slot] }])).toEqual(["available", "today", "until_back"]);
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
			for (const choice of stockChoicesOf([item])) {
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
	/** 変更前の状態（行）ごとの、選択した販売状況（列）の結果 */
	const [onSale, today, lunchOut, dinnerOut, untilBack] = states;
	it("一方の時間帯だけの売り切れを選択すると販売中に戻る時間帯を、もう一方の現在の状態から判定する", () => {
		expect(states.map((state) => [releasedSlotOf("lunch", state), releasedSlotOf("dinner", state)])).toEqual([
			[null, null],
			["dinner", "lunch"],
			[null, "lunch"],
			["dinner", null],
			["dinner", "lunch"],
		]);
		expect(releasedSlotOf("today", untilBack)).toBeNull();
	});
	it("通知では、販売中に戻した時間帯と、新しく売り切れにしたか、売り切れのままかを区別する", () => {
		expect(states.map((state) => [stockDoneOf("lunch", [state]), stockDoneOf("dinner", [state])])).toEqual([
			["lunch", "dinner"],
			["lunchLeft", "dinnerLeft"],
			["lunch", "dinnerInstead"],
			["lunchInstead", "dinner"],
			["lunchLeft", "dinnerLeft"],
		]);
		for (const choice of ["available", "today", "until_back"] as const)
			expect(states.map((state) => stockDoneOf(choice, [state]))).toEqual(states.map(() => choice));
		// 複数の料理では、すべての料理に当てはまる結果だけを示す
		expect(stockDoneOf("lunch", [dinnerOut, onSale])).toBe("lunch");
		expect(stockDoneOf("lunch", [dinnerOut, today])).toBe("lunchInstead");
	});
	it("複数の料理では、両方の時間帯に提供する料理が 1 品でもあれば、時間帯ごとの売り切れを選択できる。一方だけの料理は対象から除く", () => {
		const both = { servingSlots: [] } as const;
		const lunch = { servingSlots: ["lunch"] } as const;
		expect(stockChoicesOf([both, lunch])).toEqual(["available", "today", "lunch", "dinner", "until_back"]);
		expect(stockChoicesOf([lunch])).toEqual(["available", "today", "until_back"]);
		expect(stockTargetsOf("lunch", [both, lunch])).toEqual([both]);
		expect(stockTargetsOf("today", [both, lunch])).toEqual([both, lunch]);
	});
	it("変更できなかった場合は、選択した内容と変更前の状態から、できなかった操作と現在の状態を示す", () => {
		const failureOf = (choice: Parameters<typeof stockFailureOf>[0], ...items: typeof states) => {
			const { failed, still } = stockFailureOf(choice, items);
			return `${failed}/${still}`;
		};
		expect(failureOf("today", onSale)).toBe("soldOut/available");
		expect(failureOf("lunch", onSale)).toBe("lunch/available");
		expect(failureOf("dinner", lunchOut)).toBe("dinner/lunch");
		expect(failureOf("today", lunchOut)).toBe("soldOut/lunch");
		expect(failureOf("available", lunchOut)).toBe("available/lunch");
		// 両方が売り切れの料理を、一方だけの売り切れにする操作は、もう一方を販売中に戻す操作である
		for (const item of [today, untilBack]) {
			expect(failureOf("lunch", item)).toBe("dinnerBack/bothSlots");
			expect(failureOf("dinner", item)).toBe("lunchBack/bothSlots");
		}
		// 既に売り切れの料理では、「売り切れにできませんでした」と示さない
		expect(failureOf("until_back", today)).toBe("change/soldOut");
		expect(failureOf("today", untilBack)).toBe("change/soldOut");
		expect(failureOf("today", onSale, lunchOut)).toBe("soldOut/mixed");
	});
});

describe("メニュー全体の提供の停止", () => {
	it("料理を提供する時間帯だけを数え、すべて停止中の料理を区別する", () => {
		expect(pauseOf({ servingSlots: [] }, [])).toEqual({ slots: [], isWhole: false });
		expect(pauseOf({ servingSlots: [] }, ["lunch"])).toEqual({ slots: ["lunch"], isWhole: false });
		expect(pauseOf({ servingSlots: ["lunch"] }, ["lunch"])).toEqual({ slots: ["lunch"], isWhole: true });
		expect(pauseOf({ servingSlots: ["dinner"] }, ["lunch"])).toEqual({ slots: [], isWhole: false });
		expect(pauseOf({ servingSlots: ["lunch", "dinner"] }, ["lunch", "dinner"]).isWhole).toBe(true);
	});
});
