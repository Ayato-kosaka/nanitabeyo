/** 電話番号の見せ方と保存の形。保存は E.164（+81…）、見せるときは国内の番号なら 0 から始める */
export function toE164(input: string): string | null {
	const text = input.normalize("NFKC").replace(/[^\d+]/g, "");
	if (/^\+[1-9]\d{7,14}$/.test(text)) return text;
	if (/^0\d{9,10}$/.test(text)) return `+81${text.slice(1)}`;
	return null;
}

export { phoneText as formatPhone } from "@shared/domain/phone";
