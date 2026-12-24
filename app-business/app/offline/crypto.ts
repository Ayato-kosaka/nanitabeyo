/**
 * #2197 端末に残す台帳の暗号化。
 *
 * 【設計】鍵は取り出せない形（extractable: false）で IndexedDB に置く。鍵ごと消せば、残った中身は読めない。
 * 端末そのものを操作できる人からは守れない（鍵も同じ端末にある）。守れるのは «ファイルだけ持ち出された» とき。
 */
export type Sealed = { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };

export const createKey = () =>
	crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);

export async function seal(key: CryptoKey, value: unknown): Promise<Sealed> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const data = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv },
		key,
		new TextEncoder().encode(JSON.stringify(value)),
	);
	return { iv, data };
}

export async function open<T>(key: CryptoKey, sealed: Sealed): Promise<T> {
	const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.iv }, key, sealed.data);
	return JSON.parse(new TextDecoder().decode(plain)) as T;
}
