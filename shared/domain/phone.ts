/**
 * 画面に出す電話番号。区切りの位置が一意に決まる番号だけを区切る。
 *
 * 【設計】ほかの固定電話は市外局番の長さが地域で違い、番号計画のデータ（80KB 超）が要る。
 * 画面には読み込まず、誤った位置で区切るより、区切らずに出す。書き出しと店の公開情報は
 * サーバーの `utils/phoneDisplay.ts` が正しく区切る。
 */
const UNAMBIGUOUS = [
	/** 携帯・IP 電話 */
	/^(0[5789]0)(\d{4})(\d{4})$/,
	/** 東京 23 区など・大阪市など */
	/^(0[36])(\d{4})(\d{4})$/,
	/** フリーダイヤル・ナビダイヤル */
	/^(0120|0570)(\d{3})(\d{3})$/,
];

export function phoneText(e164: string): string {
	if (!e164.startsWith("+81")) return e164;
	const local = `0${e164.slice(3)}`;
	const split = UNAMBIGUOUS.find((pattern) => pattern.test(local));
	return split ? local.replace(split, "$1-$2-$3") : local;
}
