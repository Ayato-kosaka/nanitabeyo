// #1946 【設計】デプロイする API が要る表・列・既定値が、デプロイ先の DB に揃っているかを確かめる。
//
// 使い方: DATABASE_URL=... node scripts/assert-db-ready-for-api.mjs [--allow-behind]
//   事前に api/prisma/schema.prisma のスキーマ名をデプロイ先のものへ書き換えておくこと（retarget-prisma-schema.mjs）
//
// ## 前の検査が一度も働いていなかった理由
//
// Prisma 7 で消えた引数（--from-url）を使い、その失敗を `|| true` で捨てていた。差分の出力が
// 空なので «満たしています» と表示して通る。**検査が動かなかったことを合格と区別できない形**が
// 真因なので、ここでは prisma の失敗をそのまま失敗にし、空の DB で必ず落ちることを
// scripts/test-db-guards.sh が固定する。
//
// ## 見る向きは 2 つ
//
// | 向き | 拾うもの | 例 |
// | --- | --- | --- |
// | DB → コード | コードが使うのに DB に無いもの | migration が未適用 |
// | コード → DB | DB だけが厳しいもの | 必須・既定値なしの列をコードが知らない |
//
// 2 つ目を見ないと、`DROP COLUMN` としか出ない «コードがもう書かない必須列» を見落とし、
// 新しい行を 1 件も足せない API が本番へ出る（restaurants.address_components で起きる形）。
//
// ⚠️ DB に «余分な列» があるだけなら通す。migration を先に当てる運用では、それが正常である。
//
// ⚠️ #2194 業務スキーマ（business / booking …）が **スキーマごと** 無いのは、店向けの機能をまだ出して
// いない環境である。そこで止めると一般向けの API の修正まで出せなくなるので、警告だけにする。
// 1 度でも作られたら、その中の表・列はほかと同じ厳しさで見る。
//
// `@ignore` の付いた欄は、コードから見えない（= 無くても動く）ので «コードが使う列» に数えない。

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** 引用符の外にある sep で切る。depth を数えるのは `NUMERIC(10,2)` のコンマで切らないため */
function splitTopLevel(text, sep) {
	const parts = [];
	let depth = 0;
	let quote = null;
	let start = 0;
	for (let i = 0; i < text.length; i += 1) {
		const c = text[i];
		if (quote) {
			if (c === quote) quote = null; // '' は «閉じてすぐ開く» と同じに読めるので特別扱いは要らない
			continue;
		}
		if (c === "'" || c === '"') quote = c;
		else if (c === "(") depth += 1;
		else if (c === ")") depth -= 1;
		else if (c === sep && depth === 0) {
			parts.push(text.slice(start, i));
			start = i + 1;
		}
	}
	parts.push(text.slice(start));
	return parts.map((part) => part.trim()).filter(Boolean);
}

/** @returns {string[]} コメント行を除いた SQL 文 */
export function statements(sql) {
	return splitTopLevel(sql.replace(/^--.*$/gm, ""), ";");
}

const NAME = String.raw`((?:"[^"]+"\.)?"[^"]+")`;
const plain = (name) => name.replaceAll('"', "");

/** `ALTER TABLE x <句>, <句>` を句ごとに返す */
function* alterClauses(sql) {
	for (const statement of statements(sql)) {
		const alter = new RegExp(`^ALTER TABLE ${NAME}\\s+([\\s\\S]*)$`).exec(statement);
		if (!alter) continue;
		for (const clause of splitTopLevel(alter[2], ",")) yield { table: plain(alter[1]), clause };
	}
}

/** 値を増やすだけでは済まない enum の差は `<名前>_new` を作り直す形で出る。その値の一覧を拾う */
function recreatedEnums(sql) {
	const found = new Map();
	for (const statement of statements(sql)) {
		const create = new RegExp(`^CREATE TYPE ${NAME} AS ENUM \\(([\\s\\S]*)\\)$`).exec(statement);
		if (create && create[1].endsWith('_new"')) {
			found.set(plain(create[1]).replace(/_new$/, ""), splitTopLevel(create[2], ","));
		}
	}
	return found;
}

/** 一般向けの表が入るスキーマ。これが無い DB へは、どんなときも出さない */
const APP_SCHEMAS = ["dev", "public"];

/** スキーマごと無い業務スキーマ */
export function schemasNotCreated(toCode) {
	return statements(toCode)
		.map((statement) => /^CREATE SCHEMA(?: IF NOT EXISTS)? "([^"]+)"/.exec(statement)?.[1])
		.filter((name) => name && !APP_SCHEMAS.includes(name));
}

/**
 * @param {string} toCode DB をコードへ合わせるための SQL
 * @param {string} toDb コードを DB へ合わせるための SQL
 * @returns {string[]} デプロイを止める理由（空なら揃っている）
 */
export function findProblems(toCode, toDb) {
	const skipped = schemasNotCreated(toCode);
	const isSkipped = (name) => skipped.includes(name.split(".")[0]);
	const problems = [];

	for (const statement of statements(toCode)) {
		const create = new RegExp(`^CREATE (TABLE|TYPE|SCHEMA)(?: IF NOT EXISTS)? ${NAME}`).exec(statement);
		if (create && !create[2].endsWith('_new"') && !isSkipped(plain(create[2]))) {
			const kind = { TABLE: "表", TYPE: "型", SCHEMA: "スキーマ" }[create[1]];
			problems.push(`${kind} ${plain(create[2])} が無い`);
		}
		const value = new RegExp(`^ALTER TYPE ${NAME} ADD VALUE ('.*')$`).exec(statement);
		if (value) problems.push(`型 ${plain(value[1])} に値 ${value[2]} が無い`);
	}
	const dropped = new Set();
	for (const { table, clause } of alterClauses(toCode)) {
		const column = /^(ADD|DROP) COLUMN\s+"([^"]+)"/.exec(clause);
		if (!column) continue;
		const name = `${table}.${column[2]}`;
		if (column[1] === "DROP") dropped.add(name);
		else problems.push(dropped.has(name) ? `列 ${name} の型が違う` : `列 ${name} が無い`);
	}
	const dbEnums = recreatedEnums(toDb);
	for (const [name, values] of recreatedEnums(toCode)) {
		for (const value of values) {
			if (!dbEnums.get(name)?.includes(value)) problems.push(`型 ${name} に値 ${value} が無い`);
		}
	}

	for (const { table, clause } of alterClauses(toDb)) {
		const added = /^ADD COLUMN\s+"([^"]+)"\s+([\s\S]+)$/.exec(clause);
		// SERIAL は既定値つきだが、DDL には DEFAULT と出ない
		if (added && / NOT NULL$/.test(added[2]) && !/^(SMALL|BIG)?SERIAL\b/.test(added[2])) {
			const name = `${table}.${added[1]}`;
			if (!problems.includes(`列 ${name} の型が違う`)) {
				problems.push(`列 ${name} は必須・既定値なしなのに、コードがこの列を知らない（行を足せない）`);
			}
		}
		const strict = /^ALTER COLUMN\s+"([^"]+)"\s+(SET NOT NULL|DROP DEFAULT)$/.exec(clause);
		if (strict) {
			problems.push(
				strict[2] === "SET NOT NULL"
					? `列 ${table}.${strict[1]} は必須なのに、コードは空を許している`
					: `列 ${table}.${strict[1]} に、コードが当てにしている既定値が無い`,
			);
		}
	}
	return problems;
}

/** 型に出していない欄を除いた schema.prisma */
export function withoutIgnored(prisma) {
	return prisma.replace(/^\s+\w+\s+\S.*\s@ignore\b.*\n/gm, "");
}

function prismaDiff(...direction) {
	const result = spawnSync(
		"pnpm",
		["-C", "api", "exec", "prisma", "migrate", "diff", ...direction, "--config", "../prisma.config.ts", "--script"],
		{ cwd: ROOT, encoding: "utf8", env: process.env, maxBuffer: 64 * 1024 * 1024 },
	);
	if (result.status !== 0) {
		throw new Error(
			`prisma migrate diff が動きませんでした（終了コード ${result.status}）\n${result.stderr ?? result.error}`,
		);
	}
	return result.stdout;
}

function main() {
	const allowBehind = process.argv.includes("--allow-behind");
	if (!process.env.DATABASE_URL) {
		console.error("::error::DATABASE_URL がありません");
		return 1;
	}
	/** 緊急時は «足りないまま出す» を人が選べる。検査できなかったときも、そうと分かる文で通す */
	const stop = (message) => {
		console.log(`::${allowBehind ? "warning" : "error"}::${message}`);
		if (allowBehind) console.log("allow_schema_behind=true なので続けます（#1946）");
		return allowBehind ? 0 : 1;
	};

	let problems;
	const work = mkdtempSync(join(tmpdir(), "db-ready-"));
	try {
		const used = join(work, "schema.prisma");
		writeFileSync(used, withoutIgnored(readFileSync(join(ROOT, "api/prisma/schema.prisma"), "utf8")));
		const toCode = prismaDiff("--from-config-datasource", "--to-schema", used);
		problems = findProblems(toCode, prismaDiff("--from-schema", used, "--to-config-datasource"));
		const absent = schemasNotCreated(toCode);
		if (absent.length > 0) {
			console.log(
				`::warning::業務スキーマ ${absent.join(", ")} がこの DB にまだありません。店向けの API（とそこを読む画面）は動きません。`,
			);
		}
	} catch (error) {
		console.error(error.message);
		return stop("DB とコードを比べられませんでした。足りているかは分かっていません（上のログを参照）。");
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
	if (problems.length === 0) {
		console.log("✅ デプロイ先の DB は、コードが使う表・列・既定値を満たしています");
		return 0;
	}
	for (const problem of problems) console.log(`   ${problem}`);
	return stop(
		`デプロイ先の DB とコードが ${problems.length} 件合いません（上を参照）。先に db-migrate.yml で migration を当ててください。`,
	);
}

// テストから import されたときは実行しない
if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
