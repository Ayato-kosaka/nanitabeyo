/**
 * #2238 提供の準備中の機能。提供を開始した機能を、この一覧から外すと、札と注記がサイトのすべての節から消える。
 */
export type FeatureId = "gourmet-sites" | "pos" | "support" | "coupon";
export const PREPARING: readonly FeatureId[] = ["gourmet-sites", "pos", "support", "coupon"];
export const isPreparing = (id: FeatureId) => PREPARING.includes(id);

export const PREPARING_TAG = "提供準備中";
export const CONNECTION_NAMES = { "gourmet-sites": "サイトコントローラー", pos: "POS連携" } as const;
export type ConnectionId = keyof typeof CONNECTION_NAMES;
/** 準備中の連携を示す文。準備中の連携が無い場合は空 */
export function connectionNote(...ids: ConnectionId[]): string {
	const names = ids.filter(isPreparing).map((id) => CONNECTION_NAMES[id]);
	return names.length > 0 ? `${names.join("と")}は、提供の準備中です。` : "";
}

/** 特典の開始日の案内 */
export const BENEFIT_START = "開始日は、決まり次第ご案内します。";
/** 特典の注記。どちらも準備中ではない場合は null */
export function benefitNote(): string | null {
	const names = [isPreparing("support") && "特典1", isPreparing("coupon") && "特典2"].filter(Boolean);
	if (names.length === 0) return null;
	return `当社が負担する${names.length === 2 ? "2つの特典" : names[0]}は、提供の準備中です。${BENEFIT_START}`;
}
