#!/usr/bin/env node
// 外から写した資料（.claude/skills/*/third-party/）が、写したときのまま・安全な文章だけであることを確かめる。
//
//   node .claude/skills/company/scripts/check-third-party.mjs
//
// 【設計】写した資料は AI が読む。だから «人の目に見えない指示» と «読んだだけで動く書き方» が入り込むのがいちばん怖い。
// 1. SHA256SUMS と 1 バイトでも違えば落とす（整形や手直しで «変更なし» の表示が嘘になるのも、ここで分かる）
// 2. SHA256SUMS に無いファイルがあれば落とす（黙って足されたもの）
// 3. 見えない文字・HTML コメント・読み込み時に動く書き方（!`...`、hooks、allowed-tools）・SKILL.md という名前を落とす
// 見えない文字だけは、自分たちの .claude/ の文書にも当てる（写したあとに貼り付けた文も同じ危険を持つ）。

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const claudeDir = process.argv[2] ?? fileURLToPath(new URL("../../../", import.meta.url));

/** 画面に出ない文字。隠し指示・見た目の入れ替え（双方向制御）・タグ文字・私用領域を含む */
const INVISIBLE =
	/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u206F\u3164\uE000-\uF8FF\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFFB\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}\u{F0000}-\u{10FFFF}]/gu;
/** ⚠️ のような «絵文字 + 絵文字として出す印» は見えている文字の一部なので外す */
const EMOJI_SUFFIX = /(\p{Extended_Pictographic}|[0-9#*])\uFE0F/gu;

const RUNS_ON_LOAD = [
	[/!`/, "!`…` は、読み込んだときに許可なしで動く"],
	[/^(hooks|allowed-tools|mcpServers)\s*:/m, "hooks / allowed-tools / mcpServers を持ち込まない"],
];
/** コード例の中の HTML コメントは表示される。文書そのものに書かれたものだけを見る */
const FENCED_CODE = /^(```+|~~~+)[\s\S]*?^\1/gm;

const problems = [];
const report = (file, why) => problems.push(`${path.relative(claudeDir, file)}: ${why}`);

function filesUnder(dir) {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		return entry.isDirectory() ? filesUnder(full) : [full];
	});
}

function checkInvisible(file, text) {
	const lines = text.replace(EMOJI_SUFFIX, "$1").split("\n");
	lines.forEach((line, i) => {
		for (const hit of line.replace(/\r$/, "").matchAll(INVISIBLE)) {
			const code = hit[0].codePointAt(0).toString(16).toUpperCase().padStart(4, "0");
			report(file, `${i + 1} 行目に見えない文字 U+${code}`);
		}
	});
}

const all = filesUnder(claudeDir).filter((file) => !file.includes(`${path.sep}node_modules${path.sep}`));
for (const file of all.filter((name) => /\.(md|txt)$/.test(name))) checkInvisible(file, readFileSync(file, "utf8"));

const thirdPartyDirs = readdirSync(path.join(claudeDir, "skills"))
	.map((skill) => path.join(claudeDir, "skills", skill, "third-party"))
	.filter((dir) => existsSync(dir));

let verified = 0;
for (const dir of thirdPartyDirs) {
	const sumsPath = path.join(dir, "SHA256SUMS");
	const expected = new Map();
	if (existsSync(sumsPath)) {
		for (const line of readFileSync(sumsPath, "utf8").split("\n").filter(Boolean)) {
			const [, hash, name] = /^([0-9a-f]{64}) {2}(.+)$/.exec(line) ?? [];
			if (!name) report(sumsPath, `読めない行: ${line}`);
			else expected.set(path.join(dir, name), hash);
		}
	} else {
		report(sumsPath, "が無い");
	}
	if (!existsSync(path.join(dir, "THIRD_PARTY.md"))) report(dir, "出所を書いた THIRD_PARTY.md が無い");

	for (const file of filesUnder(dir)) {
		const base = path.basename(file);
		if (path.dirname(file) === dir && (base === "SHA256SUMS" || base === "THIRD_PARTY.md")) continue;
		const bytes = readFileSync(file);
		const hash = expected.get(file);
		expected.delete(file);
		if (!hash) report(file, "SHA256SUMS に無い");
		else if (createHash("sha256").update(bytes).digest("hex") !== hash) report(file, "写したときと中身が違う");
		else verified += 1;
		if (base === "SKILL.md") report(file, "SKILL.md のままだと別のスキルとして読まれる");
		// ライセンス文は AI への指示として読まれないので、書き方の検査は外す
		if (!/^(LICENSE|NOTICE)/.test(base)) {
			const text = bytes.toString("utf8");
			for (const [pattern, why] of RUNS_ON_LOAD) if (pattern.test(text)) report(file, why);
			if (text.replace(FENCED_CODE, "").includes("<!--"))
				report(file, "HTML コメントは表示に出ない。隠し指示になりうる");
		}
	}
	for (const missing of expected.keys()) report(missing, "SHA256SUMS にあるのに無い");
}

if (problems.length > 0) {
	console.error(`check-third-party: ${problems.length} 件\n${problems.map((line) => `  ${line}`).join("\n")}`);
	process.exit(1);
}
console.log(`check-third-party: OK（写した資料 ${verified} ファイルが原文どおり / 見えない文字 0）`);
