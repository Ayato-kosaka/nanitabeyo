// 試験で共用する入力と、起動スクリプト・コマンドの模擬実行。
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../../../", import.meta.url));
export const tmp = mkdtempSync(path.join(os.tmpdir(), "team-test-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
export const read = (p) => readFileSync(path.join(root, p), "utf8");
export const save = (name, text) => {
	const file = path.join(tmp, name);
	writeFileSync(file, typeof text === "string" ? text : JSON.stringify(text));
	return file;
};

/** 種別「画面の変更」の委譲票（見本の段階）。既定の項目は記入しない */
export const change = (over = {}) => ({
	kind: "画面の変更",
	issue: 2235,
	parent: 2232,
	surface: "consumer",
	stage: "sample",
	screens: ["店舗詳細"],
	goal: "選んだ料理の店舗で、ほかの料理の投稿を見て、予約に進める",
	owner_text: [{ id: "D-1225-08", text: "これまでの構成を壊さずに、予約の操作を 1 つにまとめる" }],
	narrowing: "なし",
	keep: ["60px のサムネイル", "投稿の 3 列の一覧", "営業時間の折りたたみ"],
	baseline: { commit: "cf7cfee8", images: ["/p/before.png"] },
	reference_images: ["/p/ref.png"],
	acceptance: { behavior: ["予約画面へ進める"], appearance: ["投稿が最初の画面に入る"], display: ["店舗詳細"] },
	reference_links: ["https://example.com/screen"],
	prior_decisions: { tickets: "「店舗詳細」で検索し、#2232 を確認した", drive: "該当する資料は無い" },
	workdir: "/w/2235",
	...over,
});
/** 基準画面との比較を合否に含める画面（分析、紹介サイト）の委譲票 */
export const gated = (surface = "analytics", over = {}) =>
	change({ surface, reference_images: refs(surface === "site" ? 6 : 3), ...over });
const refs = (n) => Array.from({ length: n }, (_, i) => `/p/ref${i + 1}.png`);
/** 種別「画面の修正」の委譲票。オーナーの受け入れと合格済みの見本を含まない */
export const fix = (over = {}) => ({
	kind: "画面の修正",
	issue: 10,
	basis: 1671,
	surface: "consumer",
	screens: ["検索"],
	goal: "検索欄の高さが 0 になる不具合を解消する",
	acceptance: { behavior: "検索欄に入力できる" },
	baseline: { commit: "cf7cfee8", images: ["/p/before.png"] },
	workdir: "/w/10",
	...over,
});

const ITEMS = ["主役", "目的", "情報の順序", "操作", "写真・画像", "色", "文字・余白", "文言", "完成度"];
export const LOOK = ["主役", "情報の量と区画", "写真・図表", "色", "文字・余白", "完成度"];
/** 基準画面ごとに、左右を入れ替えた 2 枚の比較画像。ファイル名の末尾が、変更後の側を示す */
export const comparison = (references, width = 390) => ({
	width,
	state: "通常",
	three: `/c/${width}.png`,
	blinds: references.flatMap((reference, i) =>
		["A", "B"].map((changed) => ({ reference, blind: `/c/${width}-${i + 1}-${changed}.png`, changed })),
	),
});
/** 比較画像の回答。lost は、基準画面の番号ごとの、変更後が劣る項目 */
export const compared =
	(lost = {}, over = {}) =>
	(opts, calls) => {
		const [image, no, changed] = calls.at(-1).prompt.match(/\/c\/\d+-(\d+)-([AB])\.png/);
		const items = LOOK.map((item) => ({
			item,
			better: lost[no]?.includes(item) ? (changed === "A" ? "B" : "A") : "同等",
			where: "上部",
			reason: "比較した",
		}));
		return { opened: [image], items, ...over };
	};
/** 担当の応答。判定役は、渡された画像をすべて開く */
export const answers = {
	audit: { verdict: "起動してよい", problems: [], evidence: [] },
	made: {
		status: "提出",
		preflight: {
			missing: [],
			conflicts: [],
			images_opened: ["/p/before.png", "/p/ref.png", "/p/ok.png", ...refs(6)],
			rules_read: ["consumer-app.md", "business-app.md", "site.md"].map((f) => `.claude/rules/${f}`),
		},
		comparisons: [comparison(["/p/ref.png"])],
		screenshots: ["/p/after.png"],
		metrics: { passed: true, output: "合格", color: null },
		alternatives: [],
		changed_files: ["a.tsx"],
		commit: "abcdef12",
		conditions: [],
		remaining: [],
	},
	before: (over = {}) => ({
		opened: ["/p/before.png", "/p/after.png", "/p/ok.png"],
		items: ITEMS.map((item) => ({ item, result: "同等", where: "上部", reason: "差が無い" })),
		lost: [],
		violations: [],
		unresolved: [],
		unverifiable: [],
		weakest: ["a", "b", "c"],
		...over,
	}),
	gap: { missing: [], partial: [], added: [], unchecked: [] },
	journey: { completed: true, blockers: [], confusing: [], not_shown: [] },
};
export const respond =
	(over = {}) =>
	(type, opts, calls) => {
		const a = { ...answers, blind: compared(), before: answers.before(), ...over };
		const key =
			{
				"brief-auditor": "audit",
				"ui-designer": "made",
				implementer: "made",
				"spec-gap-reviewer": "gap",
				"journey-critic": "journey",
			}[type] ?? (/基準/.test(opts.label ?? "") ? "blind" : "before");
		return typeof a[key] === "function" ? a[key](opts, calls) : a[key];
	};

/** 起動スクリプトを、担当の応答を差し替えて実行する */
export async function runFlow(args, answer = respond()) {
	const source = read(".claude/workflows/screen-change.js").replace("export const meta =", "const meta =");
	const calls = [];
	const agent = async (prompt, opts = {}) => (calls.push({ prompt, ...opts }), answer(opts.agentType, opts, calls));
	const parallel = (fs) => Promise.all(fs.map((f) => f()));
	const pipeline = (items, ...stages) =>
		Promise.all(
			items.map(async (item, i) => {
				let v = item;
				for (const s of stages) v = await s(v, item, i);
				return v;
			}),
		);
	const AsyncFunction = (async () => {}).constructor;
	const run = new AsyncFunction("args", "agent", "pipeline", "parallel", "phase", "log", source);
	const result = await run(
		args,
		agent,
		pipeline,
		parallel,
		() => {},
		() => {},
	);
	return { result, calls, types: calls.map((c) => c.agentType) };
}

export const cli = (script, args = [], env = {}, cwd = root) => {
	const r = spawnSync(process.execPath, [path.join(root, "scripts/team", script), ...args], {
		encoding: "utf8",
		cwd,
		env: { PATH: process.env.PATH, HOME: tmp, ...env },
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
/** gh の代わりに動作する模擬のコマンド。REST だけに応答し、GraphQL を使う操作は実環境と同じく失敗する */
export function fakeGh(routes) {
	const dir = mkdtempSync(path.join(tmp, "gh-"));
	writeFileSync(path.join(dir, "routes.json"), JSON.stringify(routes));
	writeFileSync(
		path.join(dir, "gh"),
		`#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const a = process.argv.slice(2);
fs.appendFileSync(path.join(__dirname, "log"), JSON.stringify(a) + "\\n");
if (a[0] !== "api" || a.includes("graphql")) { console.error("HTTP 403: GitHub GraphQL is not available"); process.exit(1); }
const i = a.findIndex((x) => x === "-X" || x === "--method");
const route = a.slice(1).find((x, n, all) => /^(repos|search)\\//.test(x) && !/^-/.test(all[n - 1] ?? "")) ?? "";
const hit = JSON.parse(fs.readFileSync(path.join(__dirname, "routes.json"), "utf8")).find(([m, r]) => m === (i < 0 ? "GET" : a[i + 1]) && new RegExp(r).test(route));
if (!hit) { console.error("HTTP 404: " + route); process.exit(1); }
process.stdout.write(typeof hit[2] === "string" ? hit[2] : JSON.stringify(hit[2]));
`,
	);
	chmodSync(path.join(dir, "gh"), 0o755);
	const log = () => {
		try {
			return readFileSync(path.join(dir, "log"), "utf8")
				.trim()
				.split("\n")
				.map((l) => JSON.parse(l));
		} catch {
			return [];
		}
	};
	return { env: { PATH: `${dir}:${process.env.PATH}`, GH_TOKEN: "x" }, log };
}
export const has = (problems, word) => {
	if (!problems.some((p) => p.includes(word))) throw new Error(`「${word}」を検出しない: ${JSON.stringify(problems)}`);
};
