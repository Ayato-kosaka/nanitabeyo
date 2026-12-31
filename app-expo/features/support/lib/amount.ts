import type { SupportTerms } from "@shared/contracts/supports";
import { applyRate } from "@shared/domain/money";

/** これより長い入力は切り捨てる。整数として正しく計算できる桁数の中に収める */
const MAX_DIGITS = 12;

/** 入力から数字だけを取り出す。全角の数字も受け付ける */
export const amountDigits = (text: string): string =>
	text
		.normalize("NFKC")
		.replace(/\D/g, "")
		.replace(/^0+(?=\d)/, "")
		.slice(0, MAX_DIGITS);

/** 応援額の内訳。どれも通貨の最小単位の整数 */
export type SupportBreakdown = {
	/** 投稿した人への報酬 */
	creatorsMinor: number;
	/** 運営 */
	operatorMinor: number;
	/** 決済と分配の費用 */
	feeMinor: number;
	/** お支払いの合計 */
	chargeMinor: number;
};

export function breakDownSupport(amountMinor: number, terms: SupportTerms): SupportBreakdown {
	const creatorsMinor = applyRate(amountMinor, terms.creatorRateBp);
	const feeMinor = applyRate(amountMinor, terms.feeRateBp, "ceil");
	return {
		creatorsMinor,
		operatorMinor: amountMinor - creatorsMinor,
		feeMinor,
		chargeMinor: amountMinor + feeMinor,
	};
}

/** 支払いへ進めない理由。進めるときは null */
export type AmountProblem = "too_small" | "too_large" | null;

export function checkSupportAmount(amountMinor: number, terms: SupportTerms): AmountProblem {
	if (amountMinor < terms.minMinor) return "too_small";
	return breakDownSupport(amountMinor, terms).chargeMinor < terms.chargeLimitMinor ? null : "too_large";
}
