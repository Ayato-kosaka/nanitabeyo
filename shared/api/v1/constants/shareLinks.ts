/**
 * 🔗 共有リンク（`/s/:token`）の共有定義（#721）。
 *
 * API・app・テストがこの 1 ファイルだけを見るようにする。
 */

/**
 * 共有できる対象の種別。
 *
 * ⚠️ **値は「対象テーブル名」にすること。** このリポジトリの `target_type` は
 * `reactions` / `contribution_tasks` / `prompt_usages` の 3 テーブルで既に使われており、
 * 値はいずれも対象テーブル名（`dish_reviews` / `dish_media` / `dish_categories`）です。
 * UI 上の呼び名（「友達投票」）を識別子へ持ち込むと、どのテーブルを指すのかが
 * コードからも DB からも読めなくなります。
 *
 * この定数は `share_links.target_type` の CHECK 制約と **同じ集合**でなければなりません
 * （migration: `infra/supabase/migrations/*_create_share_links.sql`）。
 * 片方だけ増やすと、API は 201 を返すのに INSERT が落ちます。
 */
export const SHARE_LINK_TARGET_TYPES = ["dish_media", "dish_category_group_vote_sessions"] as const;

export type ShareLinkTargetType = (typeof SHARE_LINK_TARGET_TYPES)[number];

/** 共有リンクの状態。`revoked` は解決を止めるが、SNS 側のキャッシュまでは消せない */
export const SHARE_LINK_STATUSES = ["active", "revoked"] as const;

export type ShareLinkStatus = (typeof SHARE_LINK_STATUSES)[number];

/**
 * 1 リクエストで共有できる dish_media の上限。
 *
 * `/{locale}/posts?ids=` は元々カンマ区切りで複数 ID を受けるが、
 * 無制限だと 1 リンクの解決コストが読めなくなるため上限を置く。
 */
export const SHARE_LINK_MAX_DISH_MEDIA_IDS = 20;

/**
 * トークンの format バージョン接頭辞。
 *
 * 生成方式（長さ・エンコード・digest の取り方）を変えたくなったときに、
 * 既存リンクを壊さず並行運用するための目印。
 * `s1_` 以外の接頭辞が来たら、その世代の検証器へ振り分ける。
 */
export const SHARE_LINK_TOKEN_PREFIX = "s1_";

/**
 * トークンのランダム部のバイト数。
 *
 * 128bit あれば総当たりは成立しない。DB には生トークンではなく sha256 を保存するため、
 * DB が漏れてもリンクは復元できない。
 *
 * ⚠️ ここに server secret（HMAC）を足さないこと。共有リンクは SNS 上に長期間残るので、
 * secret をローテーションした瞬間に**過去のリンクが全部死ぬ**。
 * 鍵 ID を列に持って世代管理する覚悟がないなら、素の sha256 で十分。
 */
export const SHARE_LINK_TOKEN_RANDOM_BYTES = 16;

/** `/s/:token` のパス prefix。app / api / firebase.json で同じ値を使う */
export const SHARE_LINK_PATH_PREFIX = "s";

/**
 * 共有リンクのトークンとして形が正しいか（存在するかは見ない）。
 *
 * base64url なので `A-Za-z0-9_-`。長さは `SHARE_LINK_TOKEN_RANDOM_BYTES` から決まるが、
 * 世代が増えたときのために上下幅を持たせている。
 */
export function isShareLinkTokenShape(token: string): boolean {
	if (!token.startsWith(SHARE_LINK_TOKEN_PREFIX)) return false;
	const body = token.slice(SHARE_LINK_TOKEN_PREFIX.length);
	return /^[A-Za-z0-9_-]{16,64}$/.test(body);
}

/**
 * #2194 店ページの共有。**トークンを発行しない固定の URL** `/s/restaurants/<店の ID>`。
 *
 * 【設計】`share_links` の対象（`SHARE_LINK_TARGET_TYPES`）に店を足さない。
 *
 * - 店は公開情報で、共有を «取り消す» 必要が無い。行を作っても使い道が無いまま増える
 * - 1 つの店に 1 つの URL なら、共有で張られたリンクと検索エンジン向けのページが
 *   同じ URL に集まる（トークンだと共有のたびに別の URL になり、必ず noindex にするしかない）
 * - 発行の通信が要らないので、共有ボタンを押した瞬間に共有シートが出る
 *
 * `/s/**` は既に API（Cloud Run）へ流れているので、配信の設定も変えなくてよい。
 */
export const RESTAURANT_SHARE_PATH_SEGMENT = "restaurants";

/** 共有した人の言語を運ぶクエリ。付いていれば «共有カード»、無ければ «検索エンジン向けのページ» */
export const RESTAURANT_SHARE_LOCALE_PARAM = "l";

/** 版は問わない（ID の作り方は 1 通りではない。`share-links.resolvers.ts` と同じ理由） */
const RESTAURANT_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isRestaurantIdShape(value: string): boolean {
	return RESTAURANT_ID_SHAPE.test(value);
}

/** 店ページのパス（先頭スラッシュ付き・ホストは含まない）。`locale` を渡すと共有用になる */
export function buildRestaurantSharePath(restaurantId: string, locale?: string): string {
	const path = `/${SHARE_LINK_PATH_PREFIX}/${RESTAURANT_SHARE_PATH_SEGMENT}/${restaurantId}`;
	return locale ? `${path}?${RESTAURANT_SHARE_LOCALE_PARAM}=${encodeURIComponent(locale)}` : path;
}
