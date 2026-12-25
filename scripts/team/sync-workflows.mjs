#!/usr/bin/env node
// 委譲票の検査（lib/brief.mjs の範囲）と、原則の本文（CLAUDE.md §1 の表）を、起動スクリプトへ転記する。
// 起動スクリプトは import とファイルの読み込みを使用できないためである。
//   node scripts/team/sync-workflows.mjs [--check]
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const at = (p) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const BLOCK = /\/\* brief-check:start \*\/[\s\S]*?\/\* brief-check:end \*\//;
const PRINCIPLES = /\/\* principles:start \*\/[\s\S]*?\/\* principles:end \*\//;
const source = readFileSync(at("scripts/team/lib/brief.mjs"), "utf8").match(BLOCK)[0];
const rows = [...readFileSync(at("CLAUDE.md"), "utf8").matchAll(/^\| (P\d+) \| (.+) \| [^|]+ \|$/gm)];
const principles = `/* principles:start */\nconst PRINCIPLE_TEXT = {\n${rows.map(([, no, text]) => `\t${no}: ${JSON.stringify(text)},\n`).join("")}};\n/* principles:end */`;
const target = at(".claude/workflows/screen-change.js");
const before = readFileSync(target, "utf8");
const after = before.replace(BLOCK, () => source).replace(PRINCIPLES, () => principles);
if (before === after) console.log("sync-workflows: 一致");
else if (process.argv.includes("--check")) {
	console.error("sync-workflows: 不一致。node scripts/team/sync-workflows.mjs を実行する");
	process.exit(1);
} else {
	writeFileSync(target, after);
	console.log("sync-workflows: 転記した");
}
