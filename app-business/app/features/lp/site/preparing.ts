/**
 * #2238 提供の準備中の機能。提供を開始した機能を、この一覧から外すと、札と注記がサイトのすべての節から消える。
 */
export type FeatureId = "gourmet-sites" | "pos" | "support" | "coupon";
export const PREPARING: readonly FeatureId[] = ["gourmet-sites", "pos", "support", "coupon"];
export const isPreparing = (id: FeatureId) => PREPARING.includes(id);

export const PREPARING_TAG = "提供準備中";
const CONNECTION_NOTES = {
	"gourmet-sites": "グルメサイトとの連携は、提供の準備中です。対応するグルメサイトは、確認が済み次第ご案内します。",
	pos: "POS連携は、提供の準備中です。対応するPOSは、確認が済み次第ご案内します。",
};
/** 連携の注記。準備中のものだけを返す */
export const connectionNotes = (...ids: (keyof typeof CONNECTION_NOTES)[]) =>
	ids.filter(isPreparing).map((id) => CONNECTION_NOTES[id]);

/** 特典の注記。どちらも準備中ではない場合は null */
export function benefitNote(): string | null {
	const names = [isPreparing("support") && "特典1", isPreparing("coupon") && "特典2"].filter(Boolean);
	if (names.length === 0) return null;
	return `${names.length === 2 ? "2つの特典" : names[0]}は、提供の準備中です。開始日は、決まり次第ご案内します。`;
}
