/** 電話番号の見せ方と保存の形。保存は E.164（+81…）、見せるときは国内の番号なら 0 から始める */
export function toE164(input: string): string | null {
	const text = input.normalize("NFKC").replace(/[^\d+]/g, "");
	if (/^\+[1-9]\d{7,14}$/.test(text)) return text;
	if (/^0\d{9,10}$/.test(text)) return `+81${text.slice(1)}`;
	return null;
}

export function formatPhone(e164: string): string {
	if (!e164.startsWith("+81")) return e164;
	const local = `0${e164.slice(3)}`;
	// 携帯・IP 電話だけ区切る。固定電話は市外局番の長さが地域で違うので、間違った所で切らない
	return /^0[5789]0\d{8}$/.test(local) ? local.replace(/^(\d{3})(\d{4})(\d{4})$/, "$1-$2-$3") : local;
}
