#!/usr/bin/env node
// 委譲票を検査する。画像と規則のファイルが実在することも確認する。
//   node scripts/team/check-brief.mjs <委譲票.json> [...] [--print]
// 項目は README.md の表を参照する。--print は、既定値を補った委譲票を標準出力に表示する。
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkBrief, withDefaults } from "./lib/brief.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const print = process.argv.includes("--print");
const files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (files.length === 0) {
	console.error("使い方: node scripts/team/check-brief.mjs <委譲票.json> [...] [--print]");
	process.exit(2);
}
let failed = false;
for (const file of files) {
	let input;
	try {
		input = JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		console.error(`${file}: JSON として読めない（${error.message}）`);
		failed = true;
		continue;
	}
	const problems = checkBrief(input);
	const brief = withDefaults(input);
	for (const image of [brief.baseline?.images, brief.reference_images, brief.approved_sample?.image]
		.flat()
		.filter(Boolean))
		if (!existsSync(image)) problems.push(`画像が存在しない: ${image}`);
	for (const doc of brief.read) if (!existsSync(path.resolve(root, doc))) problems.push(`読む文書が存在しない: ${doc}`);
	if (problems.length) {
		failed = true;
		console.error(`${file}: ${problems.length} 件\n${problems.map((p) => `  - ${p}`).join("\n")}`);
	} else if (print) console.log(JSON.stringify(brief, null, 2));
	else console.log(`${file}: 合格（${brief.kind}、担当 ${brief.role}、判定 ${brief.judge.join("・")}）`);
}
process.exit(failed ? 1 : 0);
