import type { Config } from "@react-router/dev/config";

/**
 * #2197 【設計】サーバーは立てない（ssr: false）。検索に載せる LP だけを事前に HTML にし、
 * ログインの内側は __spa-fallback.html 1 枚で開く（切断中も Service Worker がこの 1 枚を返す）。
 * ここに足したパスは LP の一覧（app/routes/lp/pages.ts）と揃える。
 */
import { PRERENDER_PATHS } from "./app/routes/lp/pages";

export default {
	ssr: false,
	async prerender() {
		return [...PRERENDER_PATHS];
	},
} satisfies Config;
