import { useGlobalSearchParams, usePathname, type Href } from "expo-router";

import { useLocale } from "./useLocale";

/** ログインの画面へのリンク。ログインの後は、いまの画面へ戻る（検索条件などの URL のパラメータも引き継ぐ） */
export function useLoginHref(): Href {
	const { locale } = useLocale();
	const pathname = usePathname();
	const params = useGlobalSearchParams();

	const query = new URLSearchParams();
	const inPath = new Set(pathname.split("/").map(decodeURIComponent));
	for (const [key, value] of Object.entries(params)) {
		// 言語や店舗の ID は、パスに含まれている
		if (value !== undefined && !inPath.has(String(value))) query.set(key, String(value));
	}
	const search = query.toString();
	return {
		pathname: "/[locale]/auth/login",
		params: { locale, next: search ? `${pathname}?${search}` : pathname },
	};
}
