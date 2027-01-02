const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** 接続の後に移動してよい URL か。`javascript:` などを開かないための、画面の側の確認 */
export function isReturnable(value: string): boolean {
	if (!URL.canParse(value)) return false;
	const url = new URL(value);
	return url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
}
