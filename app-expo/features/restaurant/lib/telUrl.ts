/**
 * E.164 の電話番号を、発信できる `tel:` の URL にする。
 *
 * #2194 【設計】日本のフリーダイヤル（0120 / 0800）とナビダイヤル（0570）・0990 は、
 * 国番号を付けた形（`+81120…`）では掛からない回線がある。国内の書き方のまま渡す。
 */
const JP_DOMESTIC_ONLY = /^\+81(120|800|570|990)\d+$/;

export function buildTelUrl(e164: string): string {
	return `tel:${JP_DOMESTIC_ONLY.test(e164) ? `0${e164.slice("+81".length)}` : e164}`;
}
