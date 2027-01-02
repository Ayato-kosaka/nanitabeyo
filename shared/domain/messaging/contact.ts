/** #2194 送り先の選び方と、伏せた見せ方 */
import type { MessageChannel } from "./types";

/**
 * メールアドレスの登録があるお客様にだけ、メールを送信する。登録が無ければ null（店舗から電話で連絡する）。
 *
 * #2267 【設計】電話番号だけのお客様に、自動の通知は送信しない。電話で受けた予約は、店舗が電話で連絡する
 */
export function chooseChannel(contact: { email: string | null }): { channel: MessageChannel; to: string } | null {
	return contact.email ? { channel: "email", to: contact.email } : null;
}

/** 送った記録に残す宛先。元の宛先は予約から引くので、ここには残さない */
export function maskRecipient(to: string): string {
	const at = to.lastIndexOf("@");
	return `${to.slice(0, 1)}***${at < 0 ? "" : to.slice(at)}`;
}
export const lastDigits = (phoneE164: string | null): string | null => (phoneE164 ? phoneE164.slice(-4) : null);
