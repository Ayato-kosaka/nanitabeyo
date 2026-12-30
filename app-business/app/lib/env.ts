/** ビルド時に決まる設定。ここ以外で import.meta.env を読まない（どの設定で動いているかを 1 か所で見る） */
const raw = import.meta.env as Record<string, string | boolean | undefined>;
const text = (key: string) => (typeof raw[key] === "string" && raw[key] !== "" ? (raw[key] as string) : null);

export const env = {
	/** 空なら同じドメインの /v1/**（Hosting が API へ中継する）。CORS が要らず、鍵も外へ出ない */
	apiBaseUrl: text("VITE_API_BASE_URL") ?? "",
	supabaseUrl: text("VITE_SUPABASE_URL"),
	supabaseAnonKey: text("VITE_SUPABASE_ANON_KEY"),
	/** 一般向けの «なに食べよ»。客のページから規約と店のページへ送る先 */
	consumerUrl: text("VITE_CONSUMER_APP_URL") ?? "https://app.nanitabeyo.net",
	/** このサイトを公開する URL（末尾の / は付けない）。無い間は、検索の対象にしない（features/lp/seo.ts） */
	siteUrl: text("VITE_SITE_URL"),
	/** 店舗向けサイトに表示する料金（JSON。features/lp/pricing.ts）。無い間は、料金に関する節を表示しない */
	sitePricing: text("VITE_SITE_PRICING"),
	commit: text("VITE_COMMIT_SHA") ?? "local",
	version: text("VITE_APP_VERSION") ?? "0.1.0",
	/** 手元の鍵で入る口と、部品の見本（/dev/ui）。本番のビルドでは付けない */
	isDevToolsEnabled: raw.DEV === true || raw.VITE_ENABLE_DEV_TOOLS === "1",
} as const;

export const hasSupabase = env.supabaseUrl !== null && env.supabaseAnonKey !== null;
