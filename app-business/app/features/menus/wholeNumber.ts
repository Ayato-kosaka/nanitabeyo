import { focusFirst } from "../../lib/focusInvalid";

/** 桁の上限。9,999,999 まで */
const MAX_DIGITS = 7;

/**
 * 整数の欄に入力した文字の読み取り。text は欄に残す文字、value は小数点より前の値。
 * 日本語の入力では、小数点が句点（。）になることがある
 */
export function wholeNumberOf(text: string): { text: string; value: number | null; hasDecimals: boolean } {
	const [before, ...after] = text.split(/[.。]/).map((part) => part.replace(/\D/g, ""));
	const whole = before.slice(0, MAX_DIGITS);
	const value = whole === "" ? null : Number(whole);
	if (after.length === 0) return { text: whole, value, hasDecimals: false };
	return { text: `${whole}.${after.join("").slice(0, MAX_DIGITS)}`, value, hasDecimals: true };
}

/** 小数を入力したままの金額の欄（AmountInput） */
const WITH_DECIMALS = "[data-decimals='true']";
/** 小数を入力したままの欄があるか。閉じる前に、保存していない入力として確認する */
export const hasDecimalsLeft = (): boolean => document.querySelector(WITH_DECIMALS) !== null;
/** 小数を入力したままの欄があれば、その欄へ移動する。保存の前に呼び、true の場合は保存しない */
export function stopAtDecimals(): boolean {
	if (!hasDecimalsLeft()) return false;
	focusFirst(WITH_DECIMALS);
	return true;
}
