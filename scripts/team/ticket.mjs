#!/usr/bin/env node
// 子チケットの作成・検査・検索。REST だけを使う（この環境では GraphQL を使用できない）。
//   ticket.mjs create --parent <親> --title <題名> --body-file <本文> [--dry-run]
//   ticket.mjs check <番号>        着手の条件
//   ticket.mjs check --body-file <本文>
//   ticket.mjs close <番号>        クローズの条件。クローズの操作は行わない
//   ticket.mjs ledger <親>         指示の台帳と、子チケットの本文の照合
//   ticket.mjs search <語> [...]   クローズ済みを含む検索
import { readFileSync } from "node:fs";
import { OWNER, REPO, fetchComment, fetchTicket, gh } from "./lib/github.mjs";
import { line } from "./lib/pr.mjs";
import { findPrivate, loadTerms } from "./lib/text.mjs";
import { checkClose, checkLedger, checkTicket } from "./lib/ticket.mjs";

const [command, ...rest] = process.argv.slice(2);
const arg = (name) => (rest.includes(`--${name}`) ? rest[rest.indexOf(`--${name}`) + 1] : undefined);
const finish = (name, problems) => {
	if (problems.length) {
		console.error(`${name}: 不合格 ${problems.length} 件\n${problems.map((p) => `  - ${p}`).join("\n")}`);
		process.exit(1);
	}
	console.log(`${name}: 合格`);
};
const target = rest.find((a, i) => /^#?\d+$/.test(a) && !rest[i - 1]?.startsWith("--"))?.replace("#", "");

if (command === "create" && arg("parent") && arg("title") && arg("body-file")) {
	const parent = arg("parent").replace("#", "");
	const body = readFileSync(arg("body-file"), "utf8");
	const title = arg("title").startsWith("[#") ? arg("title") : `[#${parent}] ${arg("title")}`;
	const terms = loadTerms();
	const problems = checkTicket({ body, parent: true });
	if (!terms.length) problems.push("機密の語の一覧が無い。NB_PRIVATE_DIR または CONFIDENTIAL_TERMS を設定する");
	for (const f of findPrivate(`${title}\n${body}`, terms))
		problems.push(`${f.line - 1 || "題名"} 行目に、公開しない情報がある: ${f.kind}`);
	finish("本文", problems);
	if (!rest.includes("--dry-run")) {
		const issue = gh("issues", { method: "POST", fields: { title, body } });
		// 登録に使うのは、番号ではなく id である
		gh(`issues/${parent}/sub_issues`, { method: "POST", numbers: { sub_issue_id: issue.id } });
		if (gh(`issues/${issue.number}/parent`)?.number !== Number(parent))
			finish("親への登録", [`#${issue.number} の親が #${parent} になっていない`]);
		console.log(`作成した: ${issue.html_url}（親 #${parent}）`);
	}
} else if (command === "check" && arg("body-file"))
	finish("本文", checkTicket({ body: readFileSync(arg("body-file"), "utf8"), parent: true }));
else if (command === "check" && target) finish(`チケット #${target}`, checkTicket(fetchTicket(target)));
else if (command === "close" && target) {
	const t = fetchTicket(target);
	const mine = new RegExp(`子チケット\\**\\s*[:：]\\s*#${target}\\b`);
	const openPulls = gh("pulls?state=open&per_page=100", { paginate: true })
		.filter((p) => mine.test(p.body ?? ""))
		.map((p) => `#${p.number}`);
	const url = line(t.body, "オーナーの受け入れ");
	finish(
		`クローズの条件 #${target}`,
		checkClose({ ...t, openPulls, comments: url ? { [url]: fetchComment(url) } : {}, owner: OWNER }),
	);
} else if (command === "ledger" && target) {
	const cache = new Map();
	const childBody = (n) => {
		if (!cache.has(n)) {
			try {
				cache.set(n, gh(`issues/${n}`).body ?? "");
			} catch {
				cache.set(n, null);
			}
		}
		return cache.get(n);
	};
	finish(`指示の台帳 #${target}`, checkLedger(gh(`issues/${target}`).body ?? "", childBody));
} else if (command === "search" && rest.length) {
	const q = encodeURIComponent(`repo:${REPO} is:issue ${rest.join(" ")}`);
	const r = gh(`search/issues?q=${q}&per_page=30`);
	for (const i of r.items)
		console.log(
			`#${i.number}\t${i.state === "open" ? "未完了" : `クローズ（${i.state_reason ?? "理由なし"}）`}\t${i.title}`,
		);
	console.log(`${r.total_count} 件。決定の有無は、Google ドライブと非公開の依頼の一覧でも確認する`);
} else {
	console.error("使い方: node scripts/team/ticket.mjs create|check|close|ledger|search …（先頭のコメントを参照）");
	process.exit(2);
}
