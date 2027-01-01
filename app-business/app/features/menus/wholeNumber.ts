import { focusFirst } from "../../lib/focusInvalid";

/** 金額の上限 */
export const MAX_AMOUNT = 9_999_999;
/** 金額として登録できない理由。decimal: 小数 / format: 負の符号や「500〜800」のような範囲 / tooLarge: 上限を超える */
export type AmountProblem = "decimal" | "format" | "tooLarge";

/** 日本語の入力では、小数点が句点（。）に、負の符号が長音（ー）になることがある */
const DECIMAL_POINT = /[.。]/;
const SIGN_OR_RANGE = /[-−‐–—ー~〜▲△]/;

/**
 * 整数の欄に入力した文字の読み取り。text は欄に残す文字。
 * 登録できない入力では、値を推測せず（12.5 を 125 や 12 としない）、入力した文字をそのまま残す
 */
export function wholeNumberOf(
	text: string,
	max = MAX_AMOUNT,
): { text: string; value: number | null; problem: AmountProblem | null } {
	const digits = text.replace(/\D/g, "");
	const value = digits === "" ? null : Number(digits);
	const problem = DECIMAL_POINT.test(text)
		? "decimal"
		: SIGN_OR_RANGE.test(text)
			? "format"
			: value !== null && value > max
				? "tooLarge"
				: null;
	return problem ? { text, value: null, problem } : { text: digits, value, problem };
}

/** 登録できない金額を入力したままの欄（AmountInput） */
const INVALID_AMOUNT = "[data-invalid-amount='true']";
/** 登録できない金額を入力したままの欄があるか。閉じる前に、保存していない入力として確認する */
export const hasInvalidAmount = (): boolean => document.querySelector(INVALID_AMOUNT) !== null;
/** 登録できない金額を入力したままの欄があれば、その欄へ移動する。保存の前に呼び、true の場合は保存しない */
export function stopAtInvalidAmount(): boolean {
	if (!hasInvalidAmount()) return false;
	focusFirst(INVALID_AMOUNT);
	return true;
}
