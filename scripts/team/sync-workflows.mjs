#!/usr/bin/env node
// 委譲票の検査（lib/brief.mjs の範囲）を、起動スクリプトへ転記する。起動スクリプトは import を使用できないためである。
//   node scripts/team/sync-workflows.mjs [--check]
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const at = (p) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const BLOCK = /\/\* brief-check:start \*\/[\s\S]*?\/\* brief-check:end \*\//;
const source = readFileSync(at("scripts/team/lib/brief.mjs"), "utf8").match(BLOCK)[0];
const target = at(".claude/workflows/screen-change.js");
const before = readFileSync(target, "utf8");
const after = before.replace(BLOCK, () => source);
if (before === after) console.log("sync-workflows: 一致");
else if (process.argv.includes("--check")) {
	console.error("sync-workflows: 不一致。node scripts/team/sync-workflows.mjs を実行する");
	process.exit(1);
} else {
	writeFileSync(target, after);
	console.log("sync-workflows: 転記した");
}
