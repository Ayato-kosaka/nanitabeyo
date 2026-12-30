/**
 * #2267 お客様が会員登録なしで予約（m）・順番待ち（w）・支払い（p）のページを開くための値の形（正本）。
 *
 * 【設計】2 つの形があり、どちらでも同じページが開く。
 * - 長い形（`nbm_` + 43 字）: 画面と AI サービスへ返す。短い形を追加する前に送信した通知の URL もこの形で、引き続き使える
 * - 短い形（種類の 1 字 + 英数字 11 字）: 通知の URL に使う。SMS を 1 通に収めるために短くした。
 *   11 字は約 65 ビットで、総当たりでは推測できない（推測できない値の目安とされる 64 ビット以上を保つ）
 */
export type GuestLinkKind = "m" | "w" | "p";

/** 短い形の、種類の 1 字を除いた長さ */
export const LINK_CODE_LENGTH = 11;

const SHORT = /^[mwp][0-9A-Za-z]{11}$/;
export const isLinkCode = (token: string): boolean => SHORT.test(token);

/** 形の正しい値なら、その種類。正しくなければ null（DB を検索しない） */
export function linkKindOf(token: string): GuestLinkKind | null {
	if (SHORT.test(token)) return token[0] as GuestLinkKind;
	return (/^nb([mwp])_[A-Za-z0-9_-]{43}$/.exec(token)?.[1] as GuestLinkKind | undefined) ?? null;
}
