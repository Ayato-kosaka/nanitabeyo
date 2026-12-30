import type { BrowserContext, Page, Request } from "@playwright/test";

/**
 * 🌐 自社以外の配信元から読み込むものの扱い。全 spec へ `fixtures/test.ts` で適用する。
 */

/** アプリが iframe で開く、外部サービスの埋め込みの URL（app-expo/features/dishMedia/embedUrl.ts） */
const EXTERNAL_EMBEDS =
	/^https:\/\/www\.(instagram\.com\/p\/[^/]+\/embed\/|tiktok\.com\/embed\/v2\/|youtube\.com\/embed\/)/;

/**
 * 外部サービスの埋め込みの中身を、固定のページで返す。
 *
 * 【設計】dev の実データには外部サービスの投稿が含まれ、検索結果に出ると iframe が読み込まれる。
 * CI の実行環境からの読み込みは、サービス側の制限（429）で拒否されることがあり、そのエラーは
 * アプリの失敗として記録される。埋め込みの中身は別のオリジンにあり、この試験では検証できない。
 * iframe を出すこと自体は、これまでどおり検証できる。
 */
export async function stubExternalEmbeds(context: BrowserContext): Promise<void> {
	await context.route(EXTERNAL_EMBEDS, (route) =>
		route.fulfill({ contentType: "text/html; charset=utf-8", body: "<!doctype html><title>embed</title>" }),
	);
}

/** wasm の取得を待つ上限。超えたら待たずに遷移する（取得できない場合は、アプリのエラーとして記録される） */
const WASM_TIMEOUT_MS = 10_000;

/**
 * ページを開き直す前に、取得中の wasm の完了を待つ。
 *
 * 【設計】読み込み中の表示（LoadingIndicator）の描画エンジンは、CDN から wasm を取得する。取得の途中で
 * `goto` すると、ブラウザが取得を中断し、中断のエラーがコンソールに残って試験が落ちる。通信の速さで結果が
 * 変わる原因になるため、許容するエラーを増やすのではなく、中断を起こさない。
 */
export function waitForWasmBeforeNavigation(page: Page): void {
	const loading = new Set<Request>();
	page.on("request", (request) => {
		if (/\.wasm(\?|$)/.test(request.url())) loading.add(request);
	});
	page.on("requestfinished", (request) => loading.delete(request));
	page.on("requestfailed", (request) => loading.delete(request));
	const settled = async () => {
		const deadline = Date.now() + WASM_TIMEOUT_MS;
		while (loading.size > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
	};
	const goto = page.goto.bind(page);
	const reload = page.reload.bind(page);
	page.goto = async (...args) => {
		await settled();
		return goto(...args);
	};
	page.reload = async (...args) => {
		await settled();
		return reload(...args);
	};
}
