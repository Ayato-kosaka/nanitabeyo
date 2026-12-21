#!/usr/bin/env node
/**
 * 本番ログ（`nanitabeyo_logs_prod`）へ **任意の読み取り SQL** を 1 本流すための CLI。
 *
 * ## なぜ要るか — 生ログへ降りる経路が「セッションのコネクタ」しか無かった
 *
 * `.codex/bigquery/access.md` が書いていた経路は MCP か、鍵ファイルつきの `bq` CLI の 2 つで、
 * **どちらもセッションの環境に依存する**。2026-12-21 にコネクタが再サインインを要求した時点で
 * 生ログが 1 行も読めなくなり、error-triage の Issue を «件数» までしか追えなくなった
 * （#1196 の棚卸しコメント）。
 *
 * 一方で、**本番ログの READER を持つ資格情報は CI 側に既にある**
 * （`error-triage.yml` の WIF / `secrets.GCP_TRIAGE_SERVICE_ACCOUNT`）。
 * 足りなかったのは «その資格情報で任意の SELECT を流す入口» だけだったので、ここに作る。
 * `db-script-run.yml` の SA（`feature-correction-writer@`）は 2026-10-04 に 403 を実測済みで、
 * **SA の権限を広げる提案はしない**（`scripts/ops-checks/measure_google_fallback_rate.py` の冒頭）。
 *
 * ## 課金の規則は `bq.js` のものをそのまま使う（写経しない）
 *
 * `.codex/bigquery/safety-policy.md` の 2 段ガードは、この CLI が自前で実装するのではなく
 * **`bq.js` の関数をそのまま呼ぶ**。本番の起票パイプラインと同じコードが効く。
 *
 * 1. `buildQueryRequest()` が `maximumBytesBilled` を**バイパス不能な定数**として載せる
 * 2. `estimateQuery()`（dry run = 課金なし）→ `checkEstimatedBytes()` が上限超えなら
 *    **本クエリを投げずに終わる**
 *
 * ⚠️ 2 つを別実装にすると、片方だけ直ったときに緑のまま古い上限を守り続ける
 * （CLAUDE.md「本番のロジックをテストへ写経しない」と同じ失敗の形）。
 *
 * ## 使い方
 *
 *     node scripts/error-triage/query.js --sql-file scripts/error-triage/sql/xxx.sql --out /tmp/out.json
 *     node scripts/error-triage/query.js --sql 'SELECT 1' --dry-run
 *
 * 環境変数: `GCP_PROJECT_ID`（必須） / `BQ_ACCESS_TOKEN`（必須。WIF が渡す）
 */

"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { MAX_BYTES_BILLED } = require("./constants");
const { checkEstimatedBytes, estimateQuery, runQuery, describeApiError } = require("./bq");

/* -------------------------------------------------------------------------- */
/*                               純関数（テスト対象）                           */
/* -------------------------------------------------------------------------- */

/** SQL からコメントと文字列リテラルを抜いた «骨» を返す（キーワード判定を誤らせないため）。 */
const stripNoise = (sql) =>
	String(sql)
		.replace(/\/\*[\s\S]*?\*\//g, " ")
		.replace(/--[^\n]*/g, " ")
		.replace(/#[^\n]*/g, " ")
		.replace(/'(?:[^'\\]|\\.)*'/g, "''")
		.replace(/"(?:[^"\\]|\\.)*"/g, '""');

/**
 * 読み取り専用でない SQL を**流す前に**弾く。
 *
 * ⚠️ これは «SA が書けないから大丈夫» の代わりではなく、その**前**に置く歯止めである。
 * 権限は後から変わり得るが、この関数は変わらない。
 *
 * @param {string} sql
 * @throws {Error} 読み取り専用でないとき
 */
const FORBIDDEN_KEYWORDS = [
	"insert",
	"update",
	"delete",
	"merge",
	"truncate",
	"drop",
	"create",
	"alter",
	"grant",
	"revoke",
	"export",
	"load",
	"call",
	"begin",
	"commit",
	"rollback",
	"execute",
];

const assertReadOnlySql = (sql) => {
	// ⚠️ **検査は «骨» で行い、返すのは原文である。**
	//    stripNoise() は文字列リテラルを `''` へ潰すので、潰したほうを BigQuery へ渡すと
	//    `TIMESTAMP ''` や `log_type = ''` になる。実際にそれをやって
	//    「Invalid TIMESTAMP literal」と**窓が効かず 1.39 GiB のフルスキャン見積り**を踏んだ
	//    （2026-12-21 / run 50866151299・50868130515）。
	const original = String(sql).trim().replace(/;\s*$/, "");
	const bare = stripNoise(sql).trim();
	if (!original || !bare) throw new Error("SQL が空です");

	// 複文を許さない（末尾の `;` 1 個だけは許す）
	const withoutTrailing = bare.replace(/;\s*$/, "");
	if (withoutTrailing.includes(";")) {
		throw new Error("複数の文は流せません（`;` で区切られています）");
	}
	if (!/^(with|select)\b/i.test(withoutTrailing)) {
		throw new Error("読み取り専用の SQL だけを流せます（`SELECT` か `WITH` で始めてください）");
	}
	const hit = FORBIDDEN_KEYWORDS.find((kw) => new RegExp(`\\b${kw}\\b`, "i").test(withoutTrailing));
	if (hit) {
		throw new Error(`書き込み・DDL の疑いがあるキーワード \`${hit}\` が含まれています`);
	}
	return original;
};

/**
 * `jobs.query` の `{f:[{v}]}` 形式の行を、スキーマの列名つきのオブジェクトへ直す。
 *
 * REPEATED と RECORD もそのまま辿る（生ログの `jsonPayload` は RECORD で返る）。
 *
 * @param {{fields?:ReadonlyArray<Record<string, any>>}|null} schema
 * @param {ReadonlyArray<{f?:ReadonlyArray<{v?:unknown}>}>} rows
 * @returns {Array<Record<string, any>>}
 */
const rowsToObjects = (schema, rows = []) => {
	const fields = (schema && schema.fields) || [];
	const readValue = (field, value) => {
		if (field.mode === "REPEATED") {
			return (value || []).map((item) => readValue({ ...field, mode: "NULLABLE" }, item && item.v));
		}
		if (field.type === "RECORD" || field.type === "STRUCT") {
			if (value === null || value === undefined) return null;
			return rowsToObjects({ fields: field.fields || [] }, [value])[0];
		}
		return value === undefined ? null : value;
	};
	return rows.map((row) => {
		const cells = (row && row.f) || [];
		const out = {};
		fields.forEach((field, i) => {
			out[field.name] = readValue(field, cells[i] && cells[i].v);
		});
		return out;
	});
};

/** 人間が読めるバイト数。 */
const formatBytes = (bytes) => {
	const n = Number(bytes) || 0;
	if (n < 1024) return `${n} B`;
	const units = ["KiB", "MiB", "GiB", "TiB"];
	let v = n / 1024;
	let i = 0;
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024;
		i += 1;
	}
	return `${v.toFixed(2)} ${units[i]}`;
};

/* -------------------------------------------------------------------------- */
/*                                   CLI 本体                                   */
/* -------------------------------------------------------------------------- */

const parseArgs = (argv) => {
	const out = { sql: null, sqlFile: null, out: null, dryRun: false, maxRows: 200, project: null };
	for (let i = 0; i < argv.length; i += 1) {
		const a = argv[i];
		if (a === "--sql") out.sql = argv[++i];
		else if (a === "--sql-file") out.sqlFile = argv[++i];
		else if (a === "--out") out.out = argv[++i];
		else if (a === "--max-rows") out.maxRows = Number(argv[++i]);
		else if (a === "--project") out.project = argv[++i];
		else if (a === "--dry-run") out.dryRun = true;
		else throw new Error(`不明な引数: ${a}`);
	}
	if ((out.sql && out.sqlFile) || (!out.sql && !out.sqlFile)) {
		throw new Error("--sql と --sql-file は、どちらか一方だけを指定してください");
	}
	return out;
};

const main = async (argv, { fetchImpl } = {}) => {
	const args = parseArgs(argv);
	const projectId = args.project || process.env.GCP_PROJECT_ID;
	const accessToken = process.env.BQ_ACCESS_TOKEN;
	if (!projectId) throw new Error("GCP_PROJECT_ID が未設定です");
	if (!accessToken) throw new Error("BQ_ACCESS_TOKEN が未設定です");

	const raw = args.sqlFile ? fs.readFileSync(args.sqlFile, "utf8") : args.sql;
	const sql = assertReadOnlySql(raw);

	const { estimatedBytes } = await estimateQuery({ projectId, accessToken, sql, fetchImpl });
	const guard = checkEstimatedBytes(estimatedBytes);
	console.log(`見積り: ${formatBytes(estimatedBytes)} / 上限: ${formatBytes(MAX_BYTES_BILLED)}`);
	if (!guard.ok) {
		console.error(guard.message);
		return 2;
	}
	if (args.dryRun) {
		console.log("--dry-run なので本クエリは流しません");
		return 0;
	}

	const result = await runQuery({ projectId, accessToken, sql, fetchImpl });
	const objects = rowsToObjects(result.schema, result.rows);
	console.log(
		`実行: ${objects.length} 行取得 / totalRows=${result.totalRows} / ` +
			`スキャン ${formatBytes(result.totalBytesProcessed)} / cacheHit=${result.cacheHit}`,
	);

	const payload = {
		generatedAt: new Date().toISOString(),
		estimatedBytes,
		totalBytesProcessed: result.totalBytesProcessed,
		totalRows: result.totalRows,
		cacheHit: result.cacheHit,
		rowCount: objects.length,
		rows: objects,
	};
	if (args.out) {
		fs.mkdirSync(path.dirname(args.out), { recursive: true });
		fs.writeFileSync(args.out, JSON.stringify(payload, null, 2), "utf8");
		console.log(`書き出し: ${args.out}`);
	}
	// 先頭だけ標準出力にも出す（Job Summary 用。全件は Artifact 側で見る）
	console.log(JSON.stringify(objects.slice(0, Math.max(0, args.maxRows)), null, 2));
	return 0;
};

module.exports = Object.freeze({
	FORBIDDEN_KEYWORDS,
	assertReadOnlySql,
	formatBytes,
	main,
	parseArgs,
	rowsToObjects,
	stripNoise,
});

if (require.main === module) {
	main(process.argv.slice(2))
		.then((code) => process.exit(code))
		.catch((error) => {
			console.error(describeApiError ? String(error && error.message ? error.message : error) : error);
			process.exit(1);
		});
}
