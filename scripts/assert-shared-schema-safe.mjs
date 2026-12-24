// #2194 【設計】業務スキーマ（business / booking …）に触る migration を、
// **開発と本番が同居している DB へ流させない**ための門番。
//
// 使い方: DATABASE_URL=... node scripts/assert-shared-schema-safe.mjs <file.sql> [...]
//
// 同居（1 つの DB の中に dev と public）のとき、`CREATE SCHEMA business` は DB に 1 つしか作れない。
// dev へ流すと外部キーが dev.restaurants を向いて固定され、続けて public へ流しても
// `IF NOT EXISTS` で素通りする。**どちらもエラーにならず、本番の店を登録した瞬間に壊れる**
// （手元の DB で再現済み）。適用先のスキーマ名しか見ない assert-migration-schema-scoped.mjs では
// 気づけないので、DB の側を見て止める。
//
// ⚠️ 名前の一覧はここに書かない。migrations の中で CREATE SCHEMA されているものを数える。
//    書き写すと、業務スキーマを 1 つ足した日から黙って見逃す。

import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { stripSqlNoise } from "./assert-migration-schema-scoped.mjs";

/** その SQL が作るスキーマの名前 */
export function createdSchemas(sql) {
	const re = /\bcreate\s+schema\s+(?:if\s+not\s+exists\s+)?"?([a-z_][a-z0-9_]*)"?/gi;
	return [...stripSqlNoise(sql).matchAll(re)].map((match) => match[1].toLowerCase());
}

/** その SQL が触る «環境をまたいで 1 つしか無いスキーマ»。無ければ空 */
export function sharedSchemasTouched(sql, shared) {
	const stripped = stripSqlNoise(sql);
	const touched = new Set(createdSchemas(sql));
	for (const schema of shared) {
		if (new RegExp(`(^|[^A-Za-z0-9_."])"?${schema}"?\\s*\\.\\s*["A-Za-z_]`, "im").test(stripped)) touched.add(schema);
	}
	return [...touched].sort();
}

/** 一般向けの表（restaurants）を持つスキーマの一覧。2 つ以上なら同居している */
function appSchemasInDb() {
	const query = `select n.nspname from pg_class c join pg_namespace n on n.oid = c.relnamespace
		where c.relname = 'restaurants' and c.relkind in ('r', 'p') and n.nspname in ('public', 'dev', 'test') order by 1`;
	const result = spawnSync("psql", [process.env.DATABASE_URL, "-XAtc", query], { encoding: "utf8" });
	if (result.status !== 0)
		throw new Error(`DB を見られませんでした: ${(result.stderr || String(result.error)).trim()}`);
	return result.stdout.split("\n").filter(Boolean);
}

function main(files) {
	if (files.length === 0) {
		console.error("使い方: DATABASE_URL=... node scripts/assert-shared-schema-safe.mjs <file.sql> [...]");
		return 2;
	}
	const read = (path) => readFileSync(path, "utf8");
	const shared = new Set(
		[...new Set(files.map((file) => dirname(file)))]
			.flatMap((dir) => readdirSync(dir).map((name) => join(dir, name)))
			.filter((path) => path.endsWith(".sql"))
			.flatMap((path) => createdSchemas(read(path))),
	);
	const touching = files
		.map((file) => ({ file, schemas: sharedSchemasTouched(read(file), shared) }))
		.filter(({ schemas }) => schemas.length > 0);
	if (touching.length === 0) {
		console.log(`✅ ${files.length} ファイルに、環境をまたぐスキーマへの変更はありません`);
		return 0;
	}
	if (!process.env.DATABASE_URL) {
		console.error("::error::DATABASE_URL がありません。業務スキーマの migration は DB を見てからでないと流せません");
		return 1;
	}

	const appSchemas = appSchemasInDb();
	if (appSchemas.length < 2) {
		console.log(`✅ この DB にある一般向けの表は 1 組だけです（${appSchemas.join(", ") || "まだ無い"}）`);
		return 0;
	}
	console.error(
		`::error::この DB には ${appSchemas.join(" と ")} が同居しています。業務スキーマの migration は流せません。`,
	);
	for (const { file, schemas } of touching) console.error(`   ${file} … ${schemas.join(", ")}`);
	console.error("   先に開発用の DB を別プロジェクトへ分けてください（docs/runbooks/split-development-database.md）。");
	return 1;
}

// テストから import されたときは実行しない
if (process.argv[1] === fileURLToPath(import.meta.url)) {
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (error) {
		console.error(`::error::${error.message}`);
		process.exitCode = 1;
	}
}
