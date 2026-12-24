/**
 * #2197 お金の計算で使う整数の割り算。
 *
 * 【設計】金額は «通貨の最小単位の整数»、率は 1/10000 の整数で持つ。小数で掛けると 1 円ずれるので、
 * 掛けてから 1 回だけ割り、割った所でだけ丸める。掛けた途中が 2^53 を越えうるので BigInt で計算する。
 */
export type Rounding = "floor" | "round" | "ceil";

const isInt = (value: number) => Number.isSafeInteger(value);

/** a × b ÷ divisor を 1 回だけ丸める。負の数は 0 に近いほうが «切り捨て»（引く額を多く見せない） */
export function mulDiv(factors: readonly number[], divisor: number, rounding: Rounding = "floor"): number {
	if (!factors.every(isInt) || !isInt(divisor) || divisor <= 0) throw new Error(`NOT_INTEGER: ${factors} / ${divisor}`);
	const product = factors.reduce((result, factor) => result * BigInt(factor), 1n);
	const by = BigInt(divisor);
	const size = product < 0n ? -product : product;
	let quotient = size / by;
	const rest = size % by;
	if ((rounding === "ceil" && rest > 0n) || (rounding === "round" && rest * 2n >= by)) quotient += 1n;
	const result = Number(product < 0n ? -quotient : quotient);
	if (!isInt(result)) throw new Error(`TOO_LARGE: ${factors} / ${divisor}`);
	return result === 0 ? 0 : result;
}

/** 金額 × 率（1/10000）を切り捨て */
export const applyRate = (amountMinor: number, rateBp: number, rounding: Rounding = "floor"): number =>
	mulDiv([amountMinor, rateBp], 10_000, rounding);

export const isMoney = (value: unknown): value is number => typeof value === "number" && isInt(value) && value >= 0;
