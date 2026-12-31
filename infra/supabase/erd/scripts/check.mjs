#!/usr/bin/env node
// #2357 ER 図の原本と README.md が、migration の定義と一致することを検査する（pnpm db:erd:check）。
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { findProblems } from "./lib/check.mjs";
import { ERD_DIR, readDefinitions, runCli, withServer } from "./lib/definitions.mjs";
import { readAreas, readDictionary } from "./lib/source.mjs";

await runCli(() => {
	const definitions = withServer((env) => readDefinitions(undefined, env));
	const file = path.join(ERD_DIR, "README.md");
	const readme = existsSync(file) ? readFileSync(file, "utf8") : null;
	const problems = findProblems({ ...definitions, dictionary: readDictionary(), areas: readAreas(), readme });
	if (problems.length) {
		const lines = problems.map((problem) => (process.env.GITHUB_ACTIONS ? `::error::${problem}` : `- ${problem}`));
		console.error(`${lines.join("\n")}\n不合格: ${problems.length} 件（原本の場所: infra/supabase/erd）`);
		process.exitCode = 1;
		return;
	}
	console.log(`db:erd:check: 合格（${Object.keys(definitions.tables).length} 表）`);
});
