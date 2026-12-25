#!/usr/bin/env node
// 公開する文章（Issue・PR・コミット・Actions の入力）と、オーナーへの連絡を、送信の前に検査する。
//   check-public-text.mjs [--style] [--allow <種類>] <ファイル> [...]   機密（--style で用語も検査する）
//   check-public-text.mjs --notice <ファイル>                         連絡の様式・番号の説明・決着済みの事項
//   check-public-text.mjs --diff [比較元]                             差分の追加行と、コミットの文面
//   check-public-text.mjs --published <ファイル>                      公開した後の検査（CI 用）
// --allow の種類: 認証情報・非公開の資料の URL・電話番号・メールアドレス・金額。チャットで送る連絡では「非公開の資料の URL」を許可する。
// 機密の語は CONFIDENTIAL_TERMS、PRIVATE_TERMS_FILE、$NB_PRIVATE_DIR/confidential-terms.txt のいずれかから読み、検出しても表示しない。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { checkNotice, findPrivate, findPrivateInDiff, findStyle, loadTerms } from "./lib/text.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const allow = args.flatMap((a, i) => (a === "--allow" ? [args[i + 1]] : []));
const files = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--allow");
if (!files.length && !flag("diff")) {
	console.error(
		"使い方: node scripts/team/check-public-text.mjs [--style|--notice|--published] [--allow <種類>] <ファイル> [...] ／ --diff [比較元]",
	);
	process.exit(2);
}
const terms = loadTerms();
if (!terms.length) {
	const message =
		"機密の語の一覧が無い。NB_PRIVATE_DIR の confidential-terms.txt、または CONFIDENTIAL_TERMS を設定する";
	// 公開した後の検査を不合格にしても公開は防げず、投稿のたびに失敗が続くため、警告だけとする
	if (flag("published")) console.log(`::warning::${message}。機密の語を除いて検査した`);
	else {
		console.error(`${message}。一覧が無い状態では合格としない`);
		process.exit(2);
	}
}
const problems = [],
	notes = [];
const secret = (where, list) =>
	problems.push(...list.map((f) => `${f.file ?? where}:${f.line} ${f.kind}（内容は表示しない）`));
if (flag("diff")) {
	const base = files.shift() ?? "origin/main";
	const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28 });
	secret(
		"差分",
		findPrivateInDiff(git("diff", "--unified=0", `${base}...HEAD`), terms, [
			"金額",
			"メールアドレス",
			"電話番号",
			...allow,
		]),
	);
	secret("コミットの文面", findPrivate(git("log", "--format=%B", `${base}..HEAD`), terms, ["金額", ...allow]));
}
for (const file of files) {
	const text = readFileSync(file, "utf8");
	secret(file, findPrivate(text, terms, allow));
	if (flag("style") || flag("notice"))
		problems.push(...findStyle(text).map((f) => `${file}:${f.line} 「${f.word}」 → ${f.use}`));
	if (flag("notice")) {
		const r = checkNotice(text);
		problems.push(...r.problems.map((p) => `${file}: ${p}`));
		notes.push(...r.notes.map((n) => `${file}: ${n}`));
	}
}
for (const n of notes) console.log(`確認: ${n}`);
if (problems.length) {
	console.error(`${problems.join("\n")}\n不合格: ${problems.length} 件`);
	process.exit(1);
}
console.log(`合格（機密の語 ${terms.length} 件と照合）`);
