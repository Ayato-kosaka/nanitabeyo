#!/usr/bin/env node
// 画面キャプチャ資料と操作動画集を、1 つのコマンドで作成する（構築 → 撮影 → HTML の生成 → 自動の検査）。
//
//   pnpm --filter e2e-business materials stills                      画面キャプチャ資料（out/index.html）
//   pnpm --filter e2e-business materials videos                      操作動画集（out/videos.html）
//   pnpm --filter e2e-business materials all --public                両方。第三者が閲覧してよい画面だけ
//   pnpm --filter e2e-business materials stills --only timeline,floor  指定した画面だけ
//
// --no-build を付けると、構築済みの画面を使用する。画面と場面の一覧は screens.ts と flows.ts に記載する。
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { check, findFailures } from "./check.mjs";
import { buildPage } from "./page.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const OUT = path.resolve(process.env.MATERIALS_OUT ?? path.join(HERE, "out"));
const SERVE = path.join(REPO, ".claude/skills/evidence-video/scripts/build-and-serve.sh");
const INSTALLED = "/opt/pw-browsers/chromium";
const PROJECTS = { stills: ["pc", "phone"], videos: ["video"] };

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		only: { type: "string", default: "" },
		public: { type: "boolean", default: false },
		"no-build": { type: "boolean", default: false },
	},
});
const kinds = positionals[0] === "all" ? ["stills", "videos"] : positionals;
if (kinds.length === 0 || kinds.some((kind) => !PROJECTS[kind])) {
	console.error("stills・videos・all のいずれかを指定してください");
	process.exit(2);
}

// GitHub Actions の成果物は第三者も取得できる。指定の有無にかかわらず、公開してよい画面だけを撮影する
const isPublicOnly = values.public || !!process.env.GITHUB_ACTIONS;

const git = (...args) => execFileSync("git", args, { cwd: REPO, encoding: "utf8" }).trim();
const run = (command, args, env = {}) =>
	spawnSync(command, args, { cwd: path.join(REPO, "e2e-business"), stdio: "inherit", env: { ...process.env, ...env } })
		.status;
const must = (label, ...args) => {
	if (run(...args) !== 0) throw new Error(`${label}に失敗しました`);
};

for (const name of ["plan.json", "result.json", "failed", "work"])
	rmSync(path.join(OUT, name), { recursive: true, force: true });
if (existsSync(OUT))
	for (const name of readdirSync(OUT)) if (/^sheet-\d+\.jpg$/.test(name)) rmSync(path.join(OUT, name));
if (kinds.includes("stills")) rmSync(path.join(OUT, "img"), { recursive: true, force: true });
if (kinds.includes("videos")) rmSync(path.join(OUT, "video"), { recursive: true, force: true });

// 一般向けアプリの画面（id が app- で始まる）を含む場合だけ、web 版を構築して配信する
const ids = values.only.split(",").filter(Boolean);
const isServing = await fetch("http://localhost:8788").then(
	() => true,
	() => false,
);
const hasApp = kinds.includes("stills") && (ids.length === 0 || ids.some((id) => id.startsWith("app-")));
if (hasApp && isServing && !values["no-build"]) {
	console.error(
		"ポート 8788 は使用中です。別の版の一般向けアプリを撮影するおそれがあるため、中止します。配信中の版を撮影する場合は --no-build を付けてください",
	);
	process.exit(2);
}
const needsApp = hasApp && !isServing;
let hasFailed = false;
try {
	// 認証情報を使用しない。接続先は、実在しない見本の値で構築する
	if (!values["no-build"]) {
		must("店舗管理画面の構築", "pnpm", ["--filter", "app-business", "build"], {
			VITE_SUPABASE_URL: "https://pr-check.supabase.co",
			VITE_SUPABASE_ANON_KEY: "pr-check",
		});
	}
	if (needsApp) {
		must("共通の部品の構築", "pnpm", ["--filter", "shared", "build"]);
		must("一般向けアプリの構築", "bash", [SERVE, "start"]);
	}
	// 空いているポートを使用する。固定の番号では、ほかの作業場所が配信している別の版を撮影するおそれがある
	const port = await new Promise((done) => {
		const probe = createServer().listen(0, "127.0.0.1", () => {
			const { port } = probe.address();
			probe.close(() => done(port));
		});
	});
	const projects = kinds.flatMap((kind) => PROJECTS[kind]).flatMap((name) => ["--project", name]);
	const status = run(
		"pnpm",
		["exec", "playwright", "test", "-c", "materials/playwright.config.ts", "--pass-with-no-tests", ...projects],
		{
			PLAYWRIGHT_PORT: String(port),
			MATERIALS_OUT: OUT,
			MATERIALS_ONLY: values.only,
			MATERIALS_PUBLIC: isPublicOnly ? "1" : "",
		},
	);
	hasFailed = status !== 0;
} finally {
	if (needsApp) run("bash", [SERVE, "stop"]);
}

const failures = findFailures(OUT);
const problems = hasFailed && failures.length === 0 ? ["撮影が途中で終了しました"] : failures;
if (existsSync(path.join(OUT, "plan.json"))) {
	const isMerged = spawnSync("git", ["merge-base", "--is-ancestor", "HEAD", "origin/main"], { cwd: REPO }).status === 0;
	const isEdited = git("status", "--porcelain") !== "";
	const version = {
		date: new Intl.DateTimeFormat("ja-JP", { dateStyle: "long", timeZone: "Asia/Tokyo" }).format(new Date()),
		commit: git("rev-parse", "--short=8", "HEAD"),
		state: values["no-build"]
			? "構築済みの画面を使用。コミットとの一致は未確認"
			: isEdited
				? "コミット前の変更を含む"
				: isMerged
					? "main へ統合済み"
					: "main への統合前",
	};
	if (!process.env.CI && existsSync(INSTALLED)) process.env.CHROMIUM_PATH ??= INSTALLED;
	// --only で片方の種類だけを指定した場合、対象の無い種類は、生成と検査を省略する
	const { chapters } = JSON.parse(readFileSync(path.join(OUT, "plan.json"), "utf8"));
	const sizes = {
		stills: chapters.flatMap((chapter) => chapter.groups.flatMap((group) => group.shots)).length,
		videos: chapters.flatMap((chapter) => chapter.flows).length,
	};
	const targets = kinds.filter((kind) => sizes[kind] > 0);
	for (const kind of kinds.filter((kind) => sizes[kind] === 0)) console.log(`${kind}: 対象が無いため、省略しました`);
	const files = Object.fromEntries(targets.map((kind) => [kind, buildPage(OUT, kind, version)]));
	const result = await check(OUT, files);
	problems.push(...result.problems);
	if (targets.length === 0) {
		problems.push("撮影の対象がありません。公開の対象に限定している場合は、publicAs を確認してください");
	} else {
		console.log(
			`資料: ${Object.values(files).join("、")}\n目視で確認する一覧画像:\n${result.sheets.map((file) => `  ${file}`).join("\n")}`,
		);
	}
}
console.log(
	problems.length === 0
		? "自動の検査: 合格"
		: `自動の検査: 不合格 ${problems.length} 件\n- ${problems.slice(0, 30).join("\n- ")}`,
);
process.exit(problems.length === 0 ? 0 : 1);
