/** #2194 送り先の選び方と、伏せた見せ方 */
import type { MessageChannel } from "./types";

/**
 * SMS を送信できる番号か。国内の携帯電話（060・070・080・090）だけを対象とする。
 * 国内向けの SMS を利用するため、固定電話と海外の番号には送信しない（海外のお客様にはメールで送信する）
 */
export function isTextable(phoneE164: string | null): phoneE164 is string {
	return phoneE164 !== null && /^\+81[6789]0\d{8}$/.test(phoneE164);
}

/**
 * メールアドレスがあればメール、無ければ携帯電話の SMS。どちらも無ければ null（店舗から電話で連絡する）。
 * @param prefer 優先する経路。SMS だけを契約した環境と、店舗の担当者が経路を指定した再送信で使う
 */
export function chooseChannel(
	contact: { email: string | null; phoneE164: string | null },
	prefer: MessageChannel = "email",
): { channel: MessageChannel; to: string } | null {
	const email = contact.email ? ({ channel: "email", to: contact.email } as const) : null;
	const sms = isTextable(contact.phoneE164) ? ({ channel: "sms", to: contact.phoneE164 } as const) : null;
	return prefer === "sms" ? (sms ?? email) : (email ?? sms);
}

/** 送った記録に残す宛先。元の宛先は予約から引くので、ここには残さない */
export function maskRecipient(channel: MessageChannel, to: string): string {
	if (channel === "sms") return `…${to.slice(-4)}`;
	const at = to.lastIndexOf("@");
	return `${to.slice(0, 1)}***${at < 0 ? "" : to.slice(at)}`;
}
export const lastDigits = (phoneE164: string | null): string | null => (phoneE164 ? phoneE164.slice(-4) : null);
