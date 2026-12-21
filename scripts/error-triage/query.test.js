// 汎用の読み取りクエリ CLI（`query.js`）のテスト。
//
// **本番 BigQuery には一切触りません。** `fetch` を差し替えて、
//   - 読み取り専用ガード（書き込み・DDL・複文を «流す前に» 弾く）
//   - コストガードが «本クエリを投げない» こと（dry run の 1 回だけで終わる）
//   - `{f:[{v}]}` の行がスキーマの列名つきに直ること
// を固定します。
//
// ⚠️ 上限の値そのものは `bq.js` 側のテストが持っています。ここで二重に固定すると、
//    片方だけ直したときにずれます（CLAUDE.md「同じ判定を 2 箇所に書かない」）。

"use strict";

const { MAX_BYTES_BILLED } = require("./constants");
const { assertReadOnlySql, formatBytes, main, parseArgs, rowsToObjects } = require("./query");

const makeFetch = (responses) => {
	const calls = [];
	const fetchImpl = async (url, init) => {
		calls.push({ url, init, body: init && init.body ? JSON.parse(init.body) : null });
		const next = responses[calls.length - 1];
		if (!next) throw new Error(`想定外の ${calls.length} 回目の呼び出し: ${url}`);
		return {
			ok: (next.status || 200) < 400,
			status: next.status || 200,
			text: async () => JSON.stringify(next.body),
		};
	};
	fetchImpl.calls = calls;
	return fetchImpl;
};

describe("読み取り専用ガード", () => {
	test.each([
		["SELECT 1", "SELECT 1"],
		["  with x as (select 1) select * from x  ", "with x as (select 1) select * from x"],
		["SELECT 1;", "SELECT 1"],
	])("通す: %s", (sql, expected) => {
		expect(assertReadOnlySql(sql)).toBe(expected);
	});

	test.each([
		["INSERT INTO t VALUES (1)"],
		["UPDATE t SET a = 1"],
		["DELETE FROM t"],
		["MERGE INTO t USING s ON 1=1 WHEN MATCHED THEN DELETE"],
		["CREATE TABLE t AS SELECT 1"],
		["DROP TABLE t"],
		["TRUNCATE TABLE t"],
		["EXPORT DATA OPTIONS(uri='gs://x') AS SELECT 1"],
		["CALL p()"],
		["SELECT 1; SELECT 2"],
		["SELECT 1; DROP TABLE t"],
		["-- SELECT 1\nDROP TABLE t"],
		[""],
	])("弾く: %s", (sql) => {
		expect(() => assertReadOnlySql(sql)).toThrow();
	});

	// ⚠️ 列名に含まれる語で誤爆しないこと。`created_at` / `deleted_at` は本番ログに実在する。
	test.each([
		["SELECT created_at FROM t"],
		["SELECT deleted_at, is_deleted FROM t"],
		["SELECT updated_at FROM t"],
		["SELECT COUNT(*) AS created_total FROM t"],
	])("誤爆しない: %s", (sql) => {
		expect(() => assertReadOnlySql(sql)).not.toThrow();
	});

	// コメント・文字列リテラルの中は «骨» から抜かれるので、キーワードと読まない
	test("文字列リテラルの中の語では弾かない", () => {
		expect(() => assertReadOnlySql("SELECT 'drop' AS kind FROM t")).not.toThrow();
	});

	// ⚠️ ここは **禁止キーワードの層だけが拾える入力**。`SELECT` で始まり `;` も無いので、
	//    前置き検査と複文検査はどちらも素通りする。この 3 本が無いと
	//    `FORBIDDEN_KEYWORDS` を空配列にしてもテストが緑のままになる（欠陥注入で実測した）。
	test.each([
		["SELECT * FROM t WHERE x IN (SELECT 1) UPDATE t SET a = 1"],
		["SELECT 1 /* まだ続く */ DELETE FROM t"],
		["WITH x AS (SELECT 1) MERGE INTO t USING x ON 1=1"],
	])("前置き検査を素通りする書き込みも弾く: %s", (sql) => {
		expect(() => assertReadOnlySql(sql)).toThrow(/キーワード/);
	});
});

describe("BigQuery へ渡すのは «原文» であること", () => {
	// ⚠️ ここが抜けていたせいで、検査用に文字列リテラルを潰した SQL をそのまま投げ、
	//    `TIMESTAMP ''` / `log_type = ''` になって **窓が効かず 1.39 GiB のフルスキャン見積り**を踏んだ
	//    （2026-12-21 / run 50866151299・50868130515）。検査の «骨» と送る SQL を混同しない。
	test.each([
		["SELECT 'drop' AS kind FROM t"],
		["SELECT * FROM t WHERE ts >= TIMESTAMP '2026-12-19 00:00:00+00'"],
		["SELECT * FROM t WHERE a = \"x\" -- コメント付き"],
	])("文字列リテラルとコメントを潰さずに返す: %s", (sql) => {
		expect(assertReadOnlySql(sql)).toBe(sql.trim());
	});

	test("本クエリのリクエストボディにも原文がそのまま載る", async () => {
		const saved = { ...process.env };
		Object.assign(process.env, { GCP_PROJECT_ID: "p", BQ_ACCESS_TOKEN: "t" });
		const sql = "SELECT 1 FROM t WHERE ts >= TIMESTAMP '2026-12-19 00:00:00+00'";
		const fetchImpl = makeFetch([
			{ body: { totalBytesProcessed: "100" } },
			{ body: { jobComplete: true, totalRows: "0", schema: { fields: [] }, rows: [] } },
		]);
		try {
			await main(["--sql", sql], { fetchImpl });
		} finally {
			process.env = saved;
		}
		expect(fetchImpl.calls[0].body.query).toBe(sql);
		expect(fetchImpl.calls[1].body.query).toBe(sql);
	});
});

describe("引数", () => {
	test("--sql と --sql-file の同時指定は弾く", () => {
		expect(() => parseArgs(["--sql", "SELECT 1", "--sql-file", "a.sql"])).toThrow();
	});
	test("どちらも無いのは弾く", () => {
		expect(() => parseArgs([])).toThrow();
	});
});

describe("コストガード — 見積りが上限超えなら本クエリを投げない", () => {
	const ENV = { GCP_PROJECT_ID: "p", BQ_ACCESS_TOKEN: "t" };
	let saved;
	beforeEach(() => {
		saved = { ...process.env };
		Object.assign(process.env, ENV);
	});
	afterEach(() => {
		process.env = saved;
	});

	test("上限超えなら exit code 2 で、呼び出しは dry run の 1 回だけ", async () => {
		const fetchImpl = makeFetch([{ body: { totalBytesProcessed: String(MAX_BYTES_BILLED + 1) } }]);
		const code = await main(["--sql", "SELECT 1"], { fetchImpl });
		expect(code).toBe(2);
		expect(fetchImpl.calls).toHaveLength(1);
		expect(fetchImpl.calls[0].body.dryRun).toBe(true);
	});

	test("上限内なら本クエリまで進み、dry run → 本クエリの順で 2 回", async () => {
		const fetchImpl = makeFetch([
			{ body: { totalBytesProcessed: "100" } },
			{
				body: {
					jobComplete: true,
					totalRows: "1",
					totalBytesProcessed: "100",
					schema: { fields: [{ name: "n", type: "INTEGER" }] },
					rows: [{ f: [{ v: "1" }] }],
				},
			},
		]);
		const code = await main(["--sql", "SELECT 1"], { fetchImpl });
		expect(code).toBe(0);
		expect(fetchImpl.calls).toHaveLength(2);
		expect(fetchImpl.calls[0].body.dryRun).toBe(true);
		expect(fetchImpl.calls[1].body.dryRun).toBe(false);
	});

	// ⚠️ 上限は「お願い」ではなく「バイパス不能」。本クエリにも必ず載る
	test("本クエリにも maximumBytesBilled が載る", async () => {
		const fetchImpl = makeFetch([
			{ body: { totalBytesProcessed: "100" } },
			{ body: { jobComplete: true, totalRows: "0", schema: { fields: [] }, rows: [] } },
		]);
		await main(["--sql", "SELECT 1"], { fetchImpl });
		expect(fetchImpl.calls[1].body.maximumBytesBilled).toBe(String(MAX_BYTES_BILLED));
	});

	test("書き込み SQL は BigQuery へ 1 回も出さない", async () => {
		const fetchImpl = makeFetch([]);
		await expect(main(["--sql", "DROP TABLE t"], { fetchImpl })).rejects.toThrow();
		expect(fetchImpl.calls).toHaveLength(0);
	});
});

describe("行の読み取り", () => {
	test("スキーマの列名が付く", () => {
		const schema = { fields: [{ name: "a", type: "STRING" }, { name: "b", type: "INTEGER" }] };
		expect(rowsToObjects(schema, [{ f: [{ v: "x" }, { v: "2" }] }])).toEqual([{ a: "x", b: "2" }]);
	});

	test("REPEATED は配列になる", () => {
		const schema = { fields: [{ name: "xs", type: "STRING", mode: "REPEATED" }] };
		expect(rowsToObjects(schema, [{ f: [{ v: [{ v: "p" }, { v: "q" }] }] }])).toEqual([{ xs: ["p", "q"] }]);
	});

	test("RECORD は入れ子のまま辿る", () => {
		const schema = {
			fields: [{ name: "jsonPayload", type: "RECORD", fields: [{ name: "event_name", type: "STRING" }] }],
		};
		const rows = [{ f: [{ v: { f: [{ v: "api_call_error" }] } }] }];
		expect(rowsToObjects(schema, rows)).toEqual([{ jsonPayload: { event_name: "api_call_error" } }]);
	});

	test("スキーマが無くても落ちない", () => {
		expect(rowsToObjects(null, [{ f: [{ v: "x" }] }])).toEqual([{}]);
	});
});

describe("バイト数の表示", () => {
	test.each([
		[0, "0 B"],
		[512, "512 B"],
		[1024, "1.00 KiB"],
		[1024 * 1024, "1.00 MiB"],
		[MAX_BYTES_BILLED, "953.67 MiB"],
	])("%d → %s", (bytes, expected) => {
		expect(formatBytes(bytes)).toBe(expected);
	});
});
