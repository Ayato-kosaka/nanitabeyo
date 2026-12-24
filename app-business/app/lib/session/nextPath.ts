/**
 * ログインのあとに戻る先。`next` は URL から来るので、自分のサイトの中の決まった場所だけを許す。
 * `//evil.example` と `/\evil.example` はブラウザが別サイトとして開くため、先頭 2 文字で落とす。
 */
const ALLOWED = [/^\/app(\/|$|\?)/, /^\/onboarding(\/|$|\?)/, /^\/invite\//, /^\/account(\/|$|\?)/, /^\/ops(\/|$|\?)/];

export function resolveNextPath(next: string | null | undefined, fallback = "/app"): string {
	if (!next || !next.startsWith("/") || /^\/[/\\]/.test(next)) return fallback;
	// 改行・タブはブラウザが取り除いてから解釈する
	if (/[\u0000-\u001f]/.test(next)) return fallback;
	return ALLOWED.some((pattern) => pattern.test(next)) ? next : fallback;
}
