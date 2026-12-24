// コミット済みの schema.prisma は、一般向けの表を `dev` スキーマとして書いてある。
// デプロイ先のスキーマ名へ書き換える（DB には繋がない）。
//
// 使い方: node scripts/retarget-prisma-schema.mjs <dev|public> [--file api/prisma/schema.prisma]
//
// 【設計】前は `schemas = ["dev"]` という 1 つだけの並びを sed で置き換えていた。業務スキーマが
// 並ぶ（ads, booking, business, dev, …）とその形に当たらず、置換漏れの検算も `"dev"` しか
// 見ていなかった。漏れると **別の環境の表を読む API** が本番へ出るので、書き換えたあとに
// «宣言したスキーマと、model が名乗るスキーマが過不足なく一致するか» まで見てから書き出す。

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const APP_SCHEMAS = ["dev", "public"];

export function retarget(prisma, target) {
	if (!APP_SCHEMAS.includes(target)) throw new Error(`向き先は ${APP_SCHEMAS.join(" / ")} のどちらかです: ${target}`);

	const list = /^(\s*schemas\s*=\s*)\[([^\]]*)\]/m.exec(prisma);
	if (!list) throw new Error("datasource に schemas = [...] がありません");
	const declared = [...list[2].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
	const current = declared.filter((name) => APP_SCHEMAS.includes(name));
	if (current.length !== 1) {
		throw new Error(`一般向けの表のスキーマが 1 つに決まりません: [${declared.join(", ")}]`);
	}
	const source = current[0];

	const next = declared
		.map((name) => (name === source ? target : name))
		.sort()
		.map((name) => `"${name}"`)
		.join(", ");
	const out = prisma
		.replace(list[0], () => `${list[1]}[${next}]`)
		.replaceAll(`@@schema("${source}")`, () => `@@schema("${target}")`);

	const used = new Set([...out.matchAll(/^\s*@@schema\("([^"]+)"\)/gm)].map((match) => match[1]));
	const expected = new Set(declared.map((name) => (name === source ? target : name)));
	for (const name of used)
		if (!expected.has(name)) throw new Error(`宣言に無いスキーマを名乗る model があります: ${name}`);
	if (!used.has(target)) throw new Error(`${target} を名乗る model が 1 つもありません`);
	if (source !== target) {
		// 既定値の式（dbgenerated）などに、前のスキーマ名の修飾が残っていないか
		const left = out
			.split("\n")
			.findIndex((line) => !/^\s*\/\//.test(line) && new RegExp(`"${source}"|\\b${source}\\.`).test(line));
		if (left !== -1) throw new Error(`${left + 1} 行目に ${source} が残っています: ${out.split("\n")[left].trim()}`);
	}
	return out;
}

// テストから import されたときは実行しない
if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const args = process.argv.slice(2);
	const at = args.indexOf("--file");
	const file = at === -1 ? "api/prisma/schema.prisma" : args.splice(at, 2)[1];
	try {
		writeFileSync(file, retarget(readFileSync(file, "utf8"), args[0]));
		console.log(`✅ ${file} を ${args[0]} へ向けました`);
	} catch (error) {
		console.error(`::error::${file}: ${error.message}`);
		process.exitCode = 1;
	}
}
