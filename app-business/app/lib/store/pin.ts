import type { StaffMember } from "./types";

/**
 * #2197 切れている間の交代。サーバーで一度合った番号だけを、伸ばした形で端末に覚える。
 *
 * 【設計】4 桁は 1 万通りしかなく、端末ごと持ち出されれば総当たりで分かる。守りではなく «だれが押したか» を
 * 間違えないためのもの。切れている間の操作はサーバーに届いたときに、その人の権限でもう一度確かめられる。
 */
type SavedPin = { salt: string; hash: string; savedMs: number; failures: number };
const KEEP_MS = 72 * 60 * 60 * 1000;
const MAX_FAILURES = 5;
const keyOf = (storeId: string, member: StaffMember) => `nb-business-pin:${storeId}:${member.id}`;

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
async function stretch(pin: string, salt: string): Promise<string> {
	const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 300_000 },
		material,
		256,
	);
	return toBase64(new Uint8Array(bits));
}

export async function rememberPin(storeId: string, member: StaffMember, pin: string): Promise<void> {
	const salt = toBase64(crypto.getRandomValues(new Uint8Array(16)));
	const saved: SavedPin = { salt, hash: await stretch(pin, salt), savedMs: Date.now(), failures: 0 };
	try {
		localStorage.setItem(keyOf(storeId, member), JSON.stringify(saved));
	} catch {
		// 覚えられない端末では、切れている間は交代できない
	}
}

export async function verifyPinOffline(
	storeId: string,
	member: StaffMember,
	pin: string,
): Promise<"ok" | "wrong" | "unknown"> {
	const key = keyOf(storeId, member);
	let saved: SavedPin | null = null;
	try {
		saved = JSON.parse(localStorage.getItem(key) ?? "null") as SavedPin | null;
	} catch {
		return "unknown";
	}
	if (!saved || Date.now() - saved.savedMs > KEEP_MS || saved.failures >= MAX_FAILURES) {
		localStorage.removeItem(key);
		return "unknown";
	}
	const isMatch = (await stretch(pin, saved.salt)) === saved.hash;
	localStorage.setItem(key, JSON.stringify({ ...saved, failures: isMatch ? 0 : saved.failures + 1 }));
	return isMatch ? "ok" : "wrong";
}

/** ログアウト・端末の登録を外したとき */
export function forgetPins(): void {
	for (const key of Object.keys(localStorage)) if (key.startsWith("nb-business-pin:")) localStorage.removeItem(key);
}
