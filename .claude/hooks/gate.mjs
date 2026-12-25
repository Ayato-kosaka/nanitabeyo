#!/usr/bin/env node
// PreToolUse。委譲・コミット・公開する本文・提出資料を、実行の直前に検査する。
// nanitabeyo だけで起動したセッションで動作する。複数のリポジトリを追加したセッションでは読み込まれないため、
// 同じ検査を .claude/workflows/screen-change.js、scripts/team/ のコマンド、CI（team-guard.yml）にも置く。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { checkBrief } from "../../scripts/team/lib/brief.mjs";
import { isScreen } from "../../scripts/team/lib/pr.mjs";

const input = JSON.parse(readFileSync(0, "utf8"));
const root = process.env.CLAUDE_PROJECT_DIR ?? input.cwd;
const cwd = input.cwd ?? root;
const tool = input.tool_name;
const t = input.tool_input ?? {};
const stop = (reason) => {
	console.log(
		JSON.stringify({
			hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
		}),
	);
	process.exit(0);
};
const read = (p) => {
	const file = path.resolve(cwd, p.replace(/^["']|["']$/g, ""));
	return existsSync(file) ? readFileSync(file, "utf8") : "";
};
const PRODUCT = /app-expo|app-business|lp-consumer|画面|デザイン|紹介サイト|受け入れ資料/;
const MAKE = /(?:作成|作って|実装|改修|改訂|修正|変更)(?:する|し|せよ|を行)/;
const READ_ONLY = /変更しない|読み取りだけ|調査だけ/;

/** 委譲票。…/briefs/<番号>.json のパス、または本文に含まれる JSON から読む */
function briefIn(prompt) {
	const file = prompt.match(/\/[^\s"'`]*\/briefs\/\d+\.json/)?.[0];
	const inline = prompt.match(/\{\s*"[\s\S]*\}/)?.[0];
	for (const source of [file && read(file), inline]) {
		try {
			const value = JSON.parse(source);
			if (value?.kind) return value;
		} catch {
			// 次の候補を確認する
		}
	}
	return null;
}

if (tool === "Agent" || tool === "Task") {
	const prompt = t.prompt ?? "";
	const maker = ["ui-designer", "implementer", "report-writer"].includes(t.subagent_type);
	const generic = !t.subagent_type || ["general-purpose", "claude"].includes(t.subagent_type);
	if (maker || (generic && PRODUCT.test(prompt) && MAKE.test(prompt) && !READ_ONLY.test(prompt))) {
		const brief = briefIn(prompt);
		if (!brief)
			stop(
				"委譲票が無い。画面・資料・実装の委譲では、委譲票の全文、または絶対パス（…/briefs/<子の番号>.json）を指示に含める。項目は scripts/team/README.md を参照する",
			);
		const problems = checkBrief(brief);
		if (problems.length) stop(`委譲票が不合格: ${problems.join(" / ")}`);
	}
}
if (tool === "Workflow") {
	const own = String(t.scriptPath ?? "").endsWith("/.claude/workflows/screen-change.js") || t.name === "screen-change";
	const script = t.script ?? (t.scriptPath ? read(t.scriptPath) : "");
	if (
		!own &&
		/agent\(/.test(script) &&
		/app-expo|app-business|lp-consumer/.test(script) &&
		MAKE.test(script) &&
		!READ_ONLY.test(script)
	)
		stop("画面の作成と変更は .claude/workflows/screen-change.js で起動する。委譲票の検査を通さずに、担当を起動しない");
}
if (tool === "Bash") {
	const cmd = t.command ?? "";
	if (/\bpkill\s+(?:-\w+\s+)*-\w*f/.test(cmd))
		stop("pkill -f は、自分とほかの作業のプロセスも停止する。自分が起動したプロセスの PID を指定する");
	if (/\bgit\b[^;&|\n]*\bcommit\b/.test(cmd)) {
		const file = cmd.match(/(?:-F|--file)[= ]\s*(\S+)/)?.[1];
		const staged = spawnSync("git", ["-C", cwd, "diff", "--cached", "--name-only"], { encoding: "utf8" }).stdout ?? "";
		if (staged.split("\n").some(isScreen) && !/#\d+/.test(file ? read(file) : cmd))
			stop("画面のファイルを含むコミットに、子チケットの番号（#番号）が無い");
	}
	if (/\bgh\s+workflow\s+run\s+(?:\S*\/)?notify-owner|notify-owner\.yml\/dispatches/.test(cmd))
		stop(
			"通知は node scripts/team/notify.mjs で起動する。入力は公開され、取り消せないため、検査に合格した本文だけを渡す",
		);
	const posting =
		/\bgh\s+(?:issue|pr)\s+(?:create|comment|edit|review)\b/.test(cmd) ||
		(/\bgh\s+api\b/.test(cmd) &&
			/issues|pulls|comments/.test(cmd) &&
			/(?:-X|--method)[= ]?(?:POST|PATCH|PUT)|\s-[fF]\s|--(?:raw-)?field|--input/.test(cmd));
	if (posting && !/sub_issues/.test(cmd)) {
		const file = cmd.match(/(?:--body-file|--input)[= ]\s*([^\s"']+)/)?.[1] ?? cmd.match(/body=@([^\s"']+)/)?.[1];
		if (!file && /--body\b|\s-b\s|body=/.test(cmd))
			stop("公開する本文は、ファイルに保存して検査し、--body-file または body=@<ファイル> で渡す");
		if (file) {
			const r = spawnSync(
				process.execPath,
				[path.join(root, "scripts/team/check-public-text.mjs"), "--style", path.resolve(cwd, file)],
				{ encoding: "utf8", env: process.env },
			);
			if (r.status !== 0) stop(`公開する本文が不合格: ${(r.stderr || "検査を実行できない").trim().slice(0, 600)}`);
		}
	}
}
if (/^(?:SendUserFile|mcp__claude-artifacts__publish_files)$/.test(tool)) {
	const files = [t.files]
		.flat()
		.map((f) => (typeof f === "string" ? f : f?.path))
		.filter((f) => /\.(?:html|pdf|mp4|webm)$/.test(f ?? ""));
	for (const f of files) {
		let record = null;
		try {
			record = JSON.parse(read(`${f}.verdict.json`));
		} catch {
			record = null;
		}
		// 比較のページは design-judge、そのほかの提出資料は report-reader の判定を必要とする
		if (!/^\d+-\d+ 合格/.test(record?.design_judge ?? "") && record?.report_reader !== "提出可")
			stop(
				`提出資料の判定の記録が無い: ${f}.verdict.json（{"report_reader": "提出可"}、比較のページでは {"design_judge": "<子の番号>-<回数> 合格"}）`,
			);
	}
}
