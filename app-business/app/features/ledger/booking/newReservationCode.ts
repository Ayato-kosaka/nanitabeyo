/** 電話で読み上げても聞き違えない文字だけ（0/O・1/I/L・8/B・5/S・2/Z を外す） */
const CODE_LETTERS = "34679ACDEFGHJKMNPQRTUVWXY";
export function newReservationCode(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(6));
	return Array.from(bytes, (byte) => CODE_LETTERS[byte % CODE_LETTERS.length]).join("");
}
