// EAS Build の承認の記録の検査。runs は、ビルドの workflow の実行の一覧、current は現在の実行の番号
import { COMMENT_URL, byOwner, saysYes } from "./github.mjs";

export function checkApproval({ url, comment, runs = [], current = 0, owner }) {
	if (!COMMENT_URL.test(url)) return ["承認の記録に、チケットのコメントの URL（…#issuecomment-番号）を指定する"];
	if (!comment) return ["承認の記録のコメントを取得できない"];
	const e = [];
	if (!byOwner(comment, owner)) e.push("承認の記録が、オーナー本人の投稿ではない（統括の代理の投稿は認めない）");
	if (!saysYes(comment.body)) e.push("コメントに、承認の記載が無い");
	if (!/ビルド|build/i.test(comment.body)) e.push("コメントに、ビルドを承認する旨の記載が無い");
	const id = url.match(COMMENT_URL)[3];
	const used = runs.find((r) => r.id !== current && new RegExp(`issuecomment-${id}\\b`).test(r.display_title ?? ""));
	if (used) e.push(`この承認の記録は、別の実行で使用済みである: ${used.html_url}。再実行には、新しい承認が必要である`);
	return e;
}
