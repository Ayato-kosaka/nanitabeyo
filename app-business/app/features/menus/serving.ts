/**
 * #2378 提供する時間帯・店内の価格・売り切れの判定。料理の編集・一覧・価格表・一括登録は、この結果だけを表示する。
 *
 * 【設計】ランチとディナーのどちらの価格かは priceAt、売り切れの状態は stockOf（どちらも shared/domain/menu.ts）が正本。
 * 終日の料理と、ランチとディナーの料理（間の時間帯には提供しない）は、保存する時間帯が異なり、価格と売り切れの扱いは同じ（servesBoth）。
 */
import {
	priceAt,
	servedSlots,
	SERVING_SLOTS,
	STOCK_STATES,
	stockColumns,
	stockOf,
	toStorePrices,
	type MenuItem,
	type ServingSlot,
	type StockState,
	type StorePrices,
} from "@shared/domain/menu";
import { slotChoiceOf, type SlotChoice } from "./slots";

type Served = Pick<MenuItem, "servingSlots">;

// ---- 提供する時間帯 ----

/** 画面に並べる順。値と名前の対応は slots.ts にある */
export const SERVE_CHOICES = ["all", "both", "lunch", "dinner"] as const satisfies readonly SlotChoice[];
/** ランチとディナーの両方に提供する料理か */
export const servesBoth = ({ servingSlots }: Served): boolean => servedSlots(servingSlots).length === 2;
const servesLunch = ({ servingSlots }: Served): boolean => servedSlots(servingSlots).includes("lunch");

/**
 * 料理を提供する時間帯のうち、店舗がメニュー全体の提供を停止しているもの。
 * isWhole: 提供する時間帯がすべて停止中で、料理がお客様に表示されない
 */
export type Pause = { slots: readonly ServingSlot[]; isWhole: boolean };
export function pauseOf({ servingSlots }: Served, pausedSlots: readonly ServingSlot[]): Pause {
	const served = servedSlots(servingSlots);
	const slots = served.filter((slot) => pausedSlots.includes(slot));
	return { slots, isWhole: slots.length === served.length };
}

/**
 * サイズ・追加を選択できる時間帯の選択肢と、現在の値。null は、選択肢を表示しない（料理と同じ時間帯だけになる）。
 * 時間帯を限定しない値は、料理を提供する時間帯の名前（終日など）で示す
 */
export function optionSlotsOf(
	servingSlots: MenuItem["servingSlots"],
	optionSlot: ServingSlot | null,
): { value: SlotChoice; choices: readonly SlotChoice[] } | null {
	const whole = slotChoiceOf(servingSlots);
	if (!servesBoth({ servingSlots }) && (optionSlot === null || optionSlot === whole)) return null;
	return { value: optionSlot ?? whole, choices: [whole, ...SERVING_SLOTS.filter((slot) => slot !== whole)] };
}

// ---- 店内の価格 ----

type Priced = Served & StorePrices;
/** 入力途中の価格。ランチの価格の欄を追加した後、金額を入力するまでの状態を区別する */
export type EnteredPrices = Priced & { hasLunchPrice: boolean };
export const enteredPrices = (item: Priced): EnteredPrices => ({
	servingSlots: item.servingSlots,
	priceAmount: item.priceAmount,
	lunchPriceAmount: item.lunchPriceAmount,
	hasLunchPrice: item.lunchPriceAmount !== null,
});
/** 表示する価格。lunch は、ランチとディナーの両方に提供し、ランチの価格を別に登録した料理だけに入る */
export type ShownPrices = { amount: number | null; lunch: number | null };
export function shownPrices(item: Priced | EnteredPrices): ShownPrices {
	if (servesBoth(item)) return { amount: item.priceAmount, lunch: item.lunchPriceAmount };
	const isCleared = "hasLunchPrice" in item && item.hasLunchPrice && item.lunchPriceAmount === null;
	if (servesLunch(item)) return { amount: isCleared ? null : priceAt(item, "lunch"), lunch: null };
	return { amount: item.priceAmount, lunch: null };
}
export type StorePriceKey = keyof StorePrices;
/** 表示している価格（shownPrices の amount）を入力する先。ランチだけの料理でも、別に登録したディナーの価格は変えない */
export const amountKeyOf = (item: EnteredPrices): StorePriceKey =>
	!servesBoth(item) && servesLunch(item) && item.hasLunchPrice ? "lunchPriceAmount" : "priceAmount";
/** 画面に欄がある店内の価格 */
export const shownPriceKeys = (item: EnteredPrices): readonly StorePriceKey[] =>
	servesBoth(item) && item.hasLunchPrice ? ["lunchPriceAmount", "priceAmount"] : [amountKeyOf(item)];
/** ランチの価格だけを入力し、ディナーの価格が無い状態。1 件の料理では登録できない（shared/contracts/menus.ts の lunch_price_alone） */
export const lacksDinnerPrice = (item: Priced): boolean =>
	servesBoth(item) && item.priceAmount === null && item.lunchPriceAmount !== null;
/**
 * 保存する値。提供する時間帯の価格は、表示している価格（shownPrices）と必ず一致する。
 * lacksDinnerPrice の入力はそのまま返し、変更として扱う（保存の前に理由を示す）。
 */
export function savedPrices(item: EnteredPrices): StorePrices {
	const { priceAmount, lunchPriceAmount } = item;
	if (servesBoth(item))
		return priceAmount === null
			? { priceAmount, lunchPriceAmount }
			: toStorePrices(lunchPriceAmount ?? priceAmount, priceAmount);
	const { amount } = shownPrices(item);
	// ランチの価格だけを登録することはできないため、ディナーの価格が無い料理では、表示している価格を登録する
	if (amount === null || priceAmount === null) return { priceAmount: amount, lunchPriceAmount: null };
	return toStorePrices(priceAt(item, "lunch"), priceAmount);
}

/**
 * 新しく登録する料理の価格。提供する時間帯を変更する前に入力した、画面に表示していない価格は登録しない。
 * 登録済みの料理では、savedPrices のとおり、表示していない価格を残す
 */
export function withoutHiddenPrices<T extends EnteredPrices>(item: T): T {
	if (servesBoth(item)) return item;
	return { ...item, priceAmount: shownPrices(item).amount, lunchPriceAmount: null, hasLunchPrice: false };
}

/**
 * 保存すると、お客様への表示が変わる、または登録済みの価格が無くなるもの。保存の操作と並べて示す。該当が無い場合は null。
 * - erased: 登録済みの価格が削除される。lunch と price は削除される金額。
 * - limited: 一方の時間帯だけに提供する。料理は slot の名前を付けて表示を続け、もう一方の価格は残る（keptPriceOf）。
 * 両方に該当する場合は、元の値が残らない erased を示す
 */
export type SaveEffect =
	| { kind: "erased"; lunch: number | null; price: number | null }
	| { kind: "limited"; slot: ServingSlot };
export function saveEffectOf(saved: Priced, item: EnteredPrices): SaveEffect | null {
	// この状態では保存できず、理由を価格の欄に示す
	if (lacksDinnerPrice(item)) return null;
	const { priceAmount: price, lunchPriceAmount: lunch } = saved;
	const next = savedPrices(item);
	if (price !== null && next.priceAmount === null) return { kind: "erased", lunch, price };
	// ランチの価格を削除すると、ランチもディナーの価格になる
	if (servesBoth(item) && lunch !== null && item.lunchPriceAmount === null && lunch !== next.priceAmount)
		return { kind: "erased", lunch, price: null };
	const after = servedSlots(item.servingSlots);
	const isLimited = servedSlots(saved.servingSlots).some((slot) => !after.includes(slot));
	return isLimited ? { kind: "limited", slot: after[0] } : null;
}
/** 一方の時間帯だけに提供する料理に残る、提供しない時間帯の価格。再度提供するときに使用できる。該当が無い場合は null */
export function keptPriceOf(item: EnteredPrices): { slot: ServingSlot; amount: number } | null {
	const kept = savedPrices(item);
	const slot = SERVING_SLOTS.find((one) => !servedSlots(item.servingSlots).includes(one));
	if (!slot || kept.lunchPriceAmount === null) return null;
	const amount = priceAt(kept, slot);
	return amount === null ? null : { slot, amount };
}
/**
 * 変更した価格の名前。ランチの価格を別に登録する料理は、どちらの価格かを区別する。
 * invalid は、登録できない金額を入力したままの欄。値は保存済みのままでも、保存していない入力として示す
 */
export function changedPricesOf(
	saved: Priced,
	item: EnteredPrices,
	invalid: readonly string[] = [],
): readonly ("price" | ServingSlot)[] {
	const next = savedPrices(item);
	const isInvalid = { lunch: invalid.includes("lunchPriceAmount"), dinner: invalid.includes("priceAmount") };
	const hasLunch = saved.lunchPriceAmount !== null || next.lunchPriceAmount !== null || isInvalid.lunch;
	if (!servesBoth(item) || !hasLunch) return ["price"];
	return SERVING_SLOTS.filter((slot) => isInvalid[slot] || priceAt(saved, slot) !== priceAt(next, slot));
}

/** 入力中のランチの価格。ランチに提供しない料理と、ディナーと同じ価格の料理は null */
export const lunchPriceOf = (item: Priced): number | null =>
	servesBoth(item) ? item.lunchPriceAmount : servesLunch(item) ? shownPrices(item).amount : null;
/**
 * 保存の前に、店舗の確認が必要なランチの価格。
 * left: ディナーのみの料理をランチにも提供するとき、以前のランチの価格が残っている / zero: ランチの価格を 0 円に変更した
 */
export type LunchCheck = "left" | "zero";
export function lunchCheckOf(saved: Priced | null, item: Priced): LunchCheck | null {
	const lunch = lunchPriceOf(item);
	if (lunch === null || (servesBoth(item) && lunch === item.priceAmount)) return null;
	const isLeft = saved !== null && !servesLunch(saved) && saved.lunchPriceAmount === item.lunchPriceAmount;
	if (isLeft && item.lunchPriceAmount !== null && lunch !== item.priceAmount) return "left";
	return lunch === 0 && (saved === null || priceAt(saved, "lunch") !== 0) ? "zero" : null;
}

// ---- 売り切れ ----

type Stock = Pick<MenuItem, "stock" | "soldOutSlots">;
/** 販売状況の選択肢。lunch と dinner は、その時間帯だけの本日売り切れ */
export type StockChoice = StockState | ServingSlot;
/** 画面に並べる順。その時間帯だけの売り切れは、ランチとディナーの両方に提供する料理だけで選択できる */
const STOCK_CHOICES = ["available", "today", "lunch", "dinner", "until_back"] as const satisfies readonly StockChoice[];
export const stockChoicesOf = (items: readonly Served[]): readonly StockChoice[] =>
	items.some(servesBoth) ? STOCK_CHOICES : STOCK_STATES;
/** 選択した販売状況にする料理。一方の時間帯だけに提供する料理は、時間帯ごとの売り切れの対象から除く */
export const stockTargetsOf = <T extends Served>(choice: StockChoice, items: readonly T[]): readonly T[] =>
	choice === "lunch" || choice === "dinner" ? items.filter(servesBoth) : items;
export const stockChoiceOf = ({ stock, soldOutSlots }: Stock): StockChoice =>
	stock === "available" ? (soldOutSlots[0] ?? stock) : stock;
/** 変更できなかった後の販売状況。複数の料理の状態が異なる場合は mixed */
export type StockStill = "available" | "soldOut" | ServingSlot | "mixed";
export function stockStillOf(items: readonly Stock[]): StockStill {
	const states = new Set(
		items.map((item) => {
			const choice = stockChoiceOf(item);
			return choice === "today" || choice === "until_back" ? "soldOut" : choice;
		}),
	);
	return states.size === 1 ? [...states][0] : "mixed";
}

const otherSlot = (slot: ServingSlot): ServingSlot => (slot === "lunch" ? "dinner" : "lunch");
export const isSoldOutIn = ({ stock, soldOutSlots }: Stock, slot: ServingSlot): boolean =>
	stock !== "available" || soldOutSlots.includes(slot);
/** 一方の時間帯だけの売り切れを選択すると、販売中に戻る時間帯。null は、販売中に戻る時間帯が無い */
export function releasedSlotOf(choice: StockChoice, item: Stock): ServingSlot | null {
	if (choice !== "lunch" && choice !== "dinner") return null;
	const other = otherSlot(choice);
	return isSoldOutIn(item, other) ? other : null;
}
/**
 * 変更した後の通知の種類。一方の時間帯が販売中に戻る場合は、選択した販売状況の名前だけでは分からないため、区別する。
 * lunchInstead: ディナーを販売中に戻し、ランチを売り切れにした / lunchLeft: ディナーを販売中に戻し、ランチは売り切れのまま
 */
export type StockDone = StockChoice | `${ServingSlot}${"Instead" | "Left"}`;
export function stockDoneOf(choice: StockChoice, items: readonly Stock[]): StockDone {
	if (choice !== "lunch" && choice !== "dinner") return choice;
	if (!items.every((item) => releasedSlotOf(choice, item) !== null)) return choice;
	return `${choice}${items.every((item) => isSoldOutIn(item, choice)) ? "Left" : "Instead"}`;
}
/**
 * 変更できなかった操作と、変更できなかった後の販売状況。items は変更する前の状態。
 * 操作は、API の処理の単位ではなく、選択した内容で示す。lunchBack: ランチを販売中に戻す / change: 売り切れの期間を変更する
 */
export type StockFailed = "available" | "soldOut" | "change" | ServingSlot | `${ServingSlot}Back`;
export function stockFailureOf(
	choice: StockChoice,
	items: readonly Stock[],
): { failed: StockFailed; still: StockStill | "bothSlots" } {
	const still = stockStillOf(items);
	if (choice === "available") return { failed: choice, still };
	const isAllSoldOut = still === "soldOut";
	if (choice === "lunch" || choice === "dinner")
		return isAllSoldOut ? { failed: `${otherSlot(choice)}Back`, still: "bothSlots" } : { failed: choice, still };
	return { failed: isAllSoldOut ? "change" : "soldOut", still };
}

/** 日付は比較にだけ使うため、固定の値でよい */
const DAY = "2000-01-01";
export type StockStep = { state: StockState; slot: ServingSlot | null };
/** 1 回の操作の後の状態 */
export function stockAfter(item: Stock & Served, { state, slot }: StockStep): Stock {
	const kept = (one: ServingSlot) => (item.soldOutSlots.includes(one) ? DAY : null);
	const {
		isAvailable,
		lunchSoldOutOn = kept("lunch"),
		dinnerSoldOutOn = kept("dinner"),
	} = stockColumns(state, DAY, slot);
	return stockOf({ isAvailable, lunchSoldOutOn, dinnerSoldOutOn, servingSlots: item.servingSlots }, DAY);
}
/**
 * 選択した販売状況にするための操作。
 * 1 回の操作で変更できる時間帯は 1 つのため、ランチだけの売り切れからディナーだけの売り切れへの変更は 2 回になる。途中で失敗しても、売り切れの料理を
 * 販売中と表示しないように、先に売り切れを増やし、その後にもう一方を解除する。
 */
export function stockStepsTo(choice: StockChoice, item: Stock & Served): StockStep[] {
	if (choice !== "lunch" && choice !== "dinner") return [{ state: choice, slot: null }];
	const other = otherSlot(choice);
	const mark: StockStep = { state: "today", slot: choice };
	const release: StockStep = { state: "available", slot: other };
	if (!item.soldOutSlots.includes(other)) return [mark];
	return item.soldOutSlots.includes(choice) ? [release] : [mark, release];
}
export const stockAfterAll = (item: Stock & Served, steps: readonly StockStep[]): Stock =>
	steps.reduce<Stock>((stock, step) => stockAfter({ ...stock, servingSlots: item.servingSlots }, step), item);
