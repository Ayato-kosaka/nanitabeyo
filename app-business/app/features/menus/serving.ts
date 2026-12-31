/**
 * #2378 提供する時間帯・店内の価格・売り切れの判定。料理の編集・一覧・価格表・一括登録は、この結果だけを表示する。
 *
 * 【設計】昼と夜のどちらの価格かは priceAt、売り切れの状態は stockOf（どちらも shared/domain/menu.ts）が正本。
 * 時間帯を指定していない料理と、昼と夜の両方を指定した料理は、価格も売り切れも同じ扱いになるため、どちらも «昼と夜» とする。
 */
import {
	priceAt,
	servedSlots,
	STOCK_STATES,
	stockColumns,
	stockOf,
	toStorePrices,
	type MenuItem,
	type ServingSlot,
	type StockState,
	type StorePrices,
} from "@shared/domain/menu";

type Served = Pick<MenuItem, "servingSlots">;

// ---- 提供する時間帯 ----

export const SERVE_CHOICES = ["both", "lunch", "dinner"] as const;
export type ServeChoice = (typeof SERVE_CHOICES)[number];
export const serveChoiceOf = ({ servingSlots }: Served): ServeChoice => {
	const [first, ...others] = servedSlots(servingSlots);
	return others.length > 0 ? "both" : first;
};
/** 選択した時間帯として保存する値。保存済みの値と同じ時間帯であれば、保存済みの値のままとする */
export const slotsFor = (choice: ServeChoice, saved: Served): MenuItem["servingSlots"] =>
	serveChoiceOf(saved) === choice ? saved.servingSlots : choice === "both" ? [] : [choice];

// ---- 店内の価格 ----

type Priced = Served & StorePrices;
/** 表示する価格。lunch は、昼と夜の両方に提供し、昼の価格を別に登録した料理だけに入る */
export type ShownPrices = { amount: number | null; lunch: number | null };
export function shownPrices(item: Priced): ShownPrices {
	const choice = serveChoiceOf(item);
	return choice === "both"
		? { amount: item.priceAmount, lunch: item.lunchPriceAmount }
		: { amount: priceAt(item, choice), lunch: null };
}
/** shownPrices の amount を変更した後の値。昼だけの料理では、以前の昼の価格を残さない（変更した価格が使われなくなる） */
export const withAmount = (item: Priced, priceAmount: number | null): StorePrices => ({
	priceAmount,
	lunchPriceAmount: serveChoiceOf(item) === "lunch" ? null : item.lunchPriceAmount,
});
/** 保存する値。通常の価格が無い料理には、昼の価格だけを登録できない */
export const savedPrices = ({ priceAmount, lunchPriceAmount }: StorePrices): StorePrices =>
	priceAmount === null
		? { priceAmount, lunchPriceAmount: null }
		: toStorePrices(lunchPriceAmount ?? priceAmount, priceAmount);

/**
 * 保存の前に、店舗の確認が必要な昼の価格。
 * left: 夜だけの料理を昼にも提供するとき、以前の昼の価格が残っている / zero: 昼の価格を 0 円に変更した
 */
export type LunchCheck = "left" | "zero";
export function lunchCheckOf(saved: Priced | null, item: Priced): LunchCheck | null {
	const { lunchPriceAmount } = savedPrices(item);
	const isServed = (one: Priced) => serveChoiceOf(one) !== "dinner";
	if (lunchPriceAmount === null || !isServed(item)) return null;
	const isSame = saved?.lunchPriceAmount === lunchPriceAmount;
	if (saved && isSame && !isServed(saved)) return "left";
	return lunchPriceAmount === 0 && !isSame ? "zero" : null;
}

// ---- 売り切れ ----

type Stock = Pick<MenuItem, "stock" | "soldOutSlots">;
/** 販売状況の選択肢。lunch と dinner は、その時間帯だけの本日売り切れ */
export type StockChoice = StockState | ServingSlot;
/** 昼だけ・夜だけは、昼と夜の両方に提供する料理だけで選択できる */
export const stockChoicesOf = (item: Served): readonly StockChoice[] =>
	serveChoiceOf(item) === "both" ? ["available", "today", "lunch", "dinner", "until_back"] : STOCK_STATES;
export const stockChoiceOf = ({ stock, soldOutSlots }: Stock): StockChoice =>
	stock === "available" ? (soldOutSlots[0] ?? stock) : stock;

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
 * 1 回の操作で変更できる時間帯は 1 つのため、«昼だけ» から «夜だけ» への変更は 2 回になる。
 */
export function stockStepsTo(choice: StockChoice, item: Stock & Served): StockStep[] {
	if (choice !== "lunch" && choice !== "dinner") return [{ state: choice, slot: null }];
	const other = choice === "lunch" ? "dinner" : "lunch";
	const steps: StockStep[] = item.soldOutSlots.includes(other) ? [{ state: "available", slot: other }] : [];
	return steps.length > 0 && item.soldOutSlots.includes(choice) ? steps : [...steps, { state: "today", slot: choice }];
}
export const stockAfterAll = (item: Stock & Served, steps: readonly StockStep[]): Stock =>
	steps.reduce<Stock>((stock, step) => stockAfter({ ...stock, servingSlots: item.servingSlots }, step), item);
