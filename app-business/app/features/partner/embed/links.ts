/**
 * 台帳の部品が持つリンク（/app/:storeId/…）を、POS の画面の中の住所に読み替える。
 * 無い画面（設定など）は null。`back` は «ひとつ前へ»。
 */
export function embedPathOf({ pathname, search }: Pick<URL, "pathname" | "search">): string | "back" | null {
	const rest = /^\/app\/[^/]+(\/.*)$/.exec(pathname)?.[1]?.replace(/\/$/, "");
	if (rest === undefined) return null;
	const view = /^\/ledger\/(list|floor)$/.exec(rest)?.[1];
	if (view) {
		const params = new URLSearchParams(search);
		params.set("view", view);
		return `/embed/ledger?${params}`;
	}
	if (rest === "/guests") return "back";
	if (rest === "/ledger" || /^\/(reservations|guests)\/[^/]+$/.test(rest)) return `/embed${rest}${search}`;
	return null;
}
