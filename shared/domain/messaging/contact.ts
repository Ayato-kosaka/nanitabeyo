/** #2194 送り先の選び方と、伏せた見せ方 */
import type { MessageChannel } from "./types";

/** SMS が届く番号か。日本は 070・080・090 だけ。海外の番号は見分けが付かないので送ってみる */
export function isTextable(phoneE164: string | null): phoneE164 is string {
	if (!phoneE164) return false;
	return phoneE164.startsWith("+81") ? /^\+81[789]0\d{8}$/.test(phoneE164) : true;
}

/** メールがあればメール、無ければ携帯の SMS。どちらも無ければ null（店から電話してもらう） */
export function chooseChannel(contact: {
	email: string | null;
	phoneE164: string | null;
}): { channel: MessageChannel; to: string } | null {
	if (contact.email) return { channel: "email", to: contact.email };
	if (isTextable(contact.phoneE164)) return { channel: "sms", to: contact.phoneE164 };
	return null;
}

/** 送った記録に残す宛先。元の宛先は予約から引くので、ここには残さない */
export function maskRecipient(channel: MessageChannel, to: string): string {
	if (channel === "sms") return `…${to.slice(-4)}`;
	const at = to.lastIndexOf("@");
	return `${to.slice(0, 1)}***${at < 0 ? "" : to.slice(at)}`;
}
export const lastDigits = (phoneE164: string | null): string | null => (phoneE164 ? phoneE164.slice(-4) : null);
