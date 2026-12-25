#!/usr/bin/env node
// EAS Build の承認の記録を確認する。eas-build-*.yml の最初の手順で実行する。
//   node scripts/team/assert-approval.mjs <承認のコメントの URL>
// 確認する事項: オーナー本人が GitHub から直接投稿したコメントである／承認の記載がある／ビルドを対象としている／別の実行で使用していない
import { OWNER, fetchComment, gh } from "./lib/github.mjs";
import { checkApproval } from "./lib/approval.mjs";

const url = process.argv[2] ?? "";
const comment = fetchComment(url);
const runs = ["eas-build-develop.yml", "eas-build-preview-prod.yml", "eas-build-submit-prod.yml"].flatMap(
	(file) => gh(`actions/workflows/${file}/runs?per_page=100`)?.workflow_runs ?? [],
);
const problems = checkApproval({ url, comment, runs, current: Number(process.env.GITHUB_RUN_ID ?? 0), owner: OWNER });
if (problems.length) {
	console.error(problems.map((p) => (process.env.GITHUB_ACTIONS ? `::error::${p}` : `- ${p}`)).join("\n"));
	process.exit(1);
}
console.log("assert-approval: 合格");
