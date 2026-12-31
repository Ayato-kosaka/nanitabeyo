// #2357 migration を適用した DB から、表の定義を読む。
//
// 【設計】
// - DB の作成は scripts/local-business/db.sh に任せる。CI の結合試験と同じ手順で適用し、方法を 2 つ持たない。
// - PGHOST があればそのサーバーを使う（CI のサービスコンテナ）。無ければ、一時の PostgreSQL を起動して終了時に消す。
// - DB を作成するため、同じ機械のサーバー以外は拒否する。本番・開発環境の接続先が環境変数に残っていても接続しない。
// - 店舗などの既存の表は、本番と同じ public に置いて読む。
import { execFileSync } from "node:child_process";
import { chownSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
export const ERD_DIR = path.join(ROOT, "infra/supabase/erd");
const MIGRATIONS = "infra/supabase/migrations";
const DB_SCRIPT = path.join(ROOT, "scripts/local-business/db.sh");
const SQL_FILE = fileURLToPath(new URL("./definitions.sql", import.meta.url));

const run = (command, args, options = {}) =>
	execFileSync(command, args, {
		encoding: "utf8",
		maxBuffer: 1 << 28,
		stdio: ["ignore", "pipe", "inherit"],
		...options,
	});
export const git = (...args) => run("git", ["-C", ROOT, ...args], { stdio: ["ignore", "pipe", "pipe"] }).trim();

/** 失敗の原因（migration の誤りなど）は、実行したコマンドが表示済み。経路の一覧は出力しない */
export async function runCli(main) {
	try {
		await main();
	} catch (error) {
		console.error(`失敗: ${error.message.split("\n")[0]}`);
		process.exitCode = 1;
	}
}

/** initdb のある場所。Ubuntu と Homebrew は PATH に入れないため、標準の場所も調べる */
function findServerBin() {
	const versioned = (parent, pattern, sub) =>
		existsSync(parent)
			? readdirSync(parent)
					.filter((name) => pattern.test(name))
					.sort((a, b) => Number(b.match(/\d+/)) - Number(a.match(/\d+/)))
					.map((name) => path.join(parent, name, sub))
			: [];
	const found = [
		...(process.env.PATH ?? "").split(path.delimiter),
		...versioned("/usr/lib/postgresql", /^\d+$/, "bin"),
		...versioned("/opt/homebrew/opt", /^postgresql@\d+$/, "bin"),
		...versioned("/usr/local/opt", /^postgresql@\d+$/, "bin"),
	].find((dir) => dir && existsSync(path.join(dir, "initdb")));
	if (!found)
		throw new Error(
			"PostgreSQL が見つからない。postgresql-16（contrib を含む）をインストールするか、PGHOST・PGPORT・PGUSER で起動済みのサーバーを指定する",
		);
	return found;
}

/** 接続先を PGHOST だけで決める。PGHOSTADDR と PGSERVICE は PGHOST より優先されるため除く */
function localEnv() {
	const env = { ...process.env };
	for (const name of ["PGHOSTADDR", "PGSERVICE", "PGSERVICEFILE", "PGDATABASE"]) delete env[name];
	if (env.PGHOST && !env.PGHOST.startsWith("/") && !["localhost", "127.0.0.1", "::1"].includes(env.PGHOST))
		throw new Error("PGHOST が、同じ機械のサーバーではない。DB を作成するため接続しない。PGHOST を外して実行する");
	return env;
}

/** 接続に使う環境変数を渡して work を実行し、一時のサーバーは必ず停止して消す */
export function withServer(work) {
	const env = localEnv();
	if (env.PGHOST) return work(env);
	const bin = findServerBin();
	const isRoot = process.getuid?.() === 0;
	// ソケットのパスには長さの上限があるため、可能な場合は短い /tmp を使う
	const dir = mkdtempSync(path.join(existsSync("/tmp") ? "/tmp" : os.tmpdir(), "nb-erd-"));
	const data = path.join(dir, "data");
	// PostgreSQL は root では起動しない。root の環境では postgres 利用者で実行する
	const server = (command, ...args) =>
		isRoot
			? run("runuser", ["-u", "postgres", "--", path.join(bin, command), ...args], { cwd: dir, stdio: "ignore" })
			: run(path.join(bin, command), args, { cwd: dir, stdio: "ignore" });
	let started = false;
	try {
		if (isRoot) chownSync(dir, Number(run("id", ["-u", "postgres"])), Number(run("id", ["-g", "postgres"])));
		server("initdb", "-D", data, "-U", "postgres", "--auth=trust", "--encoding=UTF8", "--locale=C");
		const options = `-k ${dir} -p 55432 -c listen_addresses='' -c fsync=off -c synchronous_commit=off -c full_page_writes=off`;
		server("pg_ctl", "-D", data, "-o", options, "-l", path.join(dir, "server.log"), "-w", "start");
		started = true;
		return work({
			...env,
			PATH: `${bin}${path.delimiter}${env.PATH}`,
			PGHOST: dir,
			PGPORT: "55432",
			PGUSER: "postgres",
			TMPDIR: dir,
		});
	} finally {
		if (started) server("pg_ctl", "-D", data, "-m", "immediate", "-w", "stop");
		rmSync(dir, { recursive: true, force: true });
	}
}

/** migration の置き場所を渡して work を実行する。commit が無い場合は、作業中のファイルを使う */
function withMigrations(commit, work) {
	if (!commit) return work(path.join(ROOT, MIGRATIONS));
	const dir = mkdtempSync(path.join(os.tmpdir(), "nb-erd-src-"));
	try {
		const archive = path.join(dir, "source.tar");
		git("archive", "--format=tar", `--output=${archive}`, commit, MIGRATIONS);
		mkdirSync(path.join(dir, "source"));
		run("tar", ["-xf", archive, "-C", path.join(dir, "source")]);
		return work(path.join(dir, "source", MIGRATIONS));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** 表示と比較に使う型の名前。postgis の代用品（db.sh）は点の型の引数を持たないため、元の宣言に戻す */
export const shortType = (type) =>
	type
		.replace("timestamp with time zone", "timestamptz")
		.replace("timestamp without time zone", "timestamp")
		.replace("time without time zone", "time")
		.replace("character varying", "varchar")
		.replace(/\bcharacter\b/, "char")
		.replace("double precision", "double")
		.replace(/^(public|extensions)\./, "")
		.replace(/^geography$/, "geography(Point,4326)");

function introspect(migrations, env) {
	const database = `nb_erd_${process.pid}`;
	const options = { env: { ...env, DB_SCHEMA: "public", MIGRATION_DIR: migrations } };
	run(DB_SCRIPT, ["clone", database], options);
	try {
		const output = run("psql", ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-d", database, "-f", SQL_FILE], options);
		const { tables, enums } = JSON.parse(output);
		for (const table of tables)
			for (const column of table.columns) {
				if (enums[column.type]) column.values = enums[column.type];
				column.type = shortType(column.type);
			}
		return Object.fromEntries(tables.map((table) => [table.id, table]));
	} finally {
		run(DB_SCRIPT, ["drop", database], options);
	}
}

/** その時点の表の定義と、図に表示する時点の説明。commit が無い場合は、作業中のファイルを読む */
export function readDefinitions(commit, env, migrationDir) {
	return withMigrations(commit, (source) => {
		const dir = migrationDir ?? source;
		const files = readdirSync(dir)
			.filter((name) => name.endsWith(".sql"))
			.sort();
		const [hash, date] = git("show", "-s", "--format=%h%n%cs", commit ?? "HEAD").split("\n");
		const edited = !commit && git("status", "--porcelain", "--", `${MIGRATIONS}/*.sql`) !== "";
		return {
			tables: introspect(dir, env),
			point: { hash, date, edited, lastMigration: files.at(-1).replace(/\.sql$/, "") },
		};
	});
}

/** 原本のファイルを読む。commit を指定した場合に、その時点に無ければ null を返す */
export function readSource(name, commit) {
	if (!commit) return JSON.parse(readFileSync(path.join(ERD_DIR, name), "utf8"));
	try {
		return JSON.parse(git("show", `${commit}:infra/supabase/erd/${name}`));
	} catch {
		return null;
	}
}
