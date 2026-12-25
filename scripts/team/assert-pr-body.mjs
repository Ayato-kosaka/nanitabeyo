#!/usr/bin/env node
// PR の本文を、変更ファイル・子チケット・オーナーのコメントと照合する。team-guard.yml から実行する。
//   環境変数: PR_BODY、BASE、HEAD（コミット）、GITHUB_REPOSITORY、GH_TOKEN、CONFIDENTIAL_TERMS（任意）
//   手元での実行: node scripts/team/assert-pr-body.mjs <本文のファイル>（比較元は origin/main）
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { OWNER, fetchComment, fetchTicket, gh } from "./lib/github.mjs";
import { checkPr, findPaidApi, line } from "./lib/pr.mjs";
import { findPrivate, loadTerms } from "./lib/text.mjs";

const body = process.argv[2] ? readFileSync(process.argv[2], "utf8") : (process.env.PR_BODY ?? "");
const range = `${process.env.BASE ?? "origin/main"}...${process.env.HEAD ?? "HEAD"}`;
const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28 });
const files = git("diff", "--name-status", "-z", range)
	.split("\0")
	.reduce((list, cell, i, all) => {
		if (/^[AMDT]$/.test(cell)) list.push({ status: cell, path: all[i + 1] });
		else if (/^[RC]\d+$/.test(cell)) list.push({ status: "R", path: all[i + 2] });
		return list;
	}, []);
for (const f of files)
	if (/\.(?:tsx?|ya?ml)$/.test(f.path))
		f.patch = git("diff", "--unified=0", range, "--", f.path)
			.split("\n")
			.filter((l) => /^[+-](?!\+\+|--)/.test(l))
			.join("\n");

const attempt = (fn) => {
	try {
		return fn();
	} catch {
		return null;
	}
};
const childNo = line(body, "子チケット").match(/#(\d+)/)?.[1];
const basisNo = line(body, "根拠のチケット").match(/#(\d+)/)?.[1];
const child = childNo && attempt(() => fetchTicket(childNo));
const problems = childNo && !child ? [`子チケット #${childNo} を取得できない`] : [];
const comments = Object.fromEntries(
	["合否の依頼", "オーナーの受け入れ"]
		.map((n) => line(body, n))
		.filter(Boolean)
		.map((url) => [url, fetchComment(url)]),
);
problems.push(
	...checkPr({
		body,
		files,
		child: child ?? undefined,
		basis: basisNo ? attempt(() => gh(`issues/${basisNo}`)) : undefined,
		comments,
		owner: OWNER,
	}),
	...findPaidApi(files),
);
for (const f of findPrivate(body, loadTerms(), ["金額"]))
	problems.push(`本文の ${f.line} 行目に、公開しない情報がある: ${f.kind}`);
if (problems.length) {
	console.error(problems.map((p) => (process.env.GITHUB_ACTIONS ? `::error::${p}` : `- ${p}`)).join("\n"));
	process.exit(1);
}
console.log("assert-pr-body: 合格");
