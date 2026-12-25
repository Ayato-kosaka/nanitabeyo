// GitHub の REST の操作。この環境では GraphQL を使用できないため、gh api の REST だけを使う。
import { execFileSync } from "node:child_process";

export const OWNER = (process.env.GITHUB_REPOSITORY ?? "Ayato-kosaka/nanitabeyo").split("/")[0];
export const REPO = process.env.GITHUB_REPOSITORY ?? "Ayato-kosaka/nanitabeyo";

/** fields の値は文字列として、numbers の値は数値として渡す */
export function gh(route, { method = "GET", fields = {}, numbers = {}, paginate = false } = {}) {
	const args = ["api", route.startsWith("search/") ? route : `repos/${REPO}/${route}`];
	if (method !== "GET") args.push("-X", method);
	if (paginate) args.push("--paginate", "--slurp");
	for (const [k, v] of Object.entries(fields)) args.push("-f", `${k}=${v}`);
	for (const [k, v] of Object.entries(numbers)) args.push("-F", `${k}=${v}`);
	const out = execFileSync("gh", args, { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] });
	const data = out.trim() ? JSON.parse(out) : null;
	return paginate ? data.flat() : data;
}
/** 子チケット。親が無い場合は 404 が返る */
export function fetchTicket(number) {
	const issue = gh(`issues/${number}`);
	let parent = null;
	try {
		parent = gh(`issues/${number}/parent`);
	} catch {
		parent = null;
	}
	return {
		number: Number(number),
		id: issue.id,
		state: issue.state,
		title: issue.title,
		body: issue.body ?? "",
		parent,
	};
}
export const COMMENT_URL = /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/(?:issues|pull)\/(\d+)#issuecomment-(\d+)$/;
/** コメントの URL から、投稿者・経路・日時・本文を取得する。取得できない場合は undefined */
export function fetchComment(url) {
	const m = url?.match(COMMENT_URL);
	if (!m || m[1] !== REPO) return undefined;
	try {
		const c = gh(`issues/comments/${m[3]}`);
		// 統括の投稿はオーナーのアカウントを使うが、GitHub App を経由するため performed_via_github_app で区別できる
		return {
			author: c.user?.login,
			app: c.performed_via_github_app?.slug ?? null,
			at: c.created_at,
			body: c.body ?? "",
			issue: Number(m[2]),
		};
	} catch {
		return undefined;
	}
}
/** オーナー本人が GitHub の画面またはアプリから投稿したコメントか */
export const byOwner = (c, owner = OWNER) => c?.author === owner && c.app === null;
/** 合格・承認の記載があり、否定・差し戻し・修正の指示が無いか。条件付きの合格は、修正の後に改めて記録を得る */
export const saysYes = (text) => {
	const body = (text ?? "").normalize("NFKC");
	const yes = /合格|承認|(?<![A-Za-z])OK(?![A-Za-z])|マージして|終わらせて|問題(?:な[いしく]|ありません|ございません)/i;
	const no =
		/不合格|(?:合格|承認|OK)(?:と|に)?(?:は|では|じゃ)(?:しない|しません|できない|できません|ない|なく|ありません|まだ|言え)|承認(?:しない|しません|でき(?:ない|ません)|を?見送|前)|差し戻|修正して|直して|やり直|(?<![A-Za-z])NG(?![A-Za-z])/i;
	return yes.test(body) && !no.test(body);
};
