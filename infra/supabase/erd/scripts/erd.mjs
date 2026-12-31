#!/usr/bin/env node
// #2357 ER 図を出力する。使い方は infra/supabase/erd/README.md。
//   pnpm db:erd                                      現在の構造の HTML を出力し、README.md を更新する
//   pnpm db:erd --base <コミット> [--head <コミット>]   2 つの時点の差分の HTML を出力する（head の省略は、作業中のファイル）
//   --out <ファイル>                                  出力先を変える
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { ERD_DIR, git, readDefinitions, runCli, withServer } from "./lib/definitions.mjs";
import { addLayouts } from "./lib/layout.mjs";
import { buildModel } from "./lib/model.mjs";
import { buildPage } from "./lib/page.mjs";
import { buildReadme } from "./lib/readme.mjs";
import { findSourceProblems, readAreas, readDictionary } from "./lib/source.mjs";

const { values: args } = parseArgs({
	args: process.argv.slice(2).filter((arg) => arg !== "--"),
	options: { base: { type: "string" }, head: { type: "string" }, out: { type: "string" } },
});
const resolveCommit = (name) => {
	if (!name) return undefined;
	try {
		return git("rev-parse", "--verify", "--quiet", `${name}^{commit}`);
	} catch {
		console.error(`コミットが見つからない: ${name}（浅い取得の場合は git fetch で取得する）`);
		process.exit(2);
	}
};
const [baseCommit, headCommit] = [resolveCommit(args.base), resolveCommit(args.head)];

const readPoint = (commit, env) => {
	const definitions = readDefinitions(commit, env);
	const schemas = [...new Set(Object.keys(definitions.tables).map((id) => id.split(".")[0]))];
	return { ...definitions, dictionary: readDictionary(schemas, commit), areas: readAreas(commit) };
};
await runCli(async () => {
	const { head, base } = withServer((env) => ({
		head: readPoint(headCommit, env),
		base: baseCommit && readPoint(baseCommit, env),
	}));
	const fallback = { dictionary: readDictionary(), areas: readAreas() };
	const model = buildModel({ head, base, fallback });

	if (!base && !headCommit) {
		const file = path.join(ERD_DIR, "README.md");
		writeFileSync(file, buildReadme(model));
		console.log(`更新: ${file}`);
		const problems = findSourceProblems(head.tables, head.dictionary, head.areas);
		if (problems.length) console.warn(`警告: 原本に ${problems.length} 件の不足がある。pnpm db:erd:check で確認する`);
	}
	const out = path.resolve(
		process.env.INIT_CWD ?? ".",
		args.out ?? path.join(ERD_DIR, "dist", base ? "erd-diff.html" : "erd.html"),
	);
	mkdirSync(path.dirname(out), { recursive: true });
	writeFileSync(out, buildPage(await addLayouts(model)));
	console.log(`出力: ${out}`);
});
