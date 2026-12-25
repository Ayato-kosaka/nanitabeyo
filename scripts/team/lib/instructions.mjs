// 指示書（CLAUDE.md、.claude/**）の検査。
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { KINDS } from "./brief.mjs";
import { checkDecidedMap } from "./decided.mjs";
import { findStyle } from "./text.mjs";

export const LIMITS = { claude: 150, always: 200, rules: 60, agents: 60, skills: 300 };
/** 起動時に全員へ渡す規則。これ以外は paths を必須とする */
const ALWAYS_LOADED = new Set(["decided.md"]);
const JUDGES = ["brief-auditor", "design-judge", "spec-gap-reviewer", "journey-critic", "report-reader"];
/** 行数の上限を超えている既存のスキル。期限までに分割する。追加しない */
const OVER_LIMIT_UNTIL = { "ec2-chrome-operate": "2027-01-31" };
/** 廃止した名称。スキルとして呼び出せないため、参照を残さない */
const RETIRED = [
	[/project-lead/, "lead"],
	[/parallel-development/, "lead"],
	[/(?<![\w-])ui-review(?![\w-])/, "screen-design・design-judge"],
	[/assert-(?:pr-tickets|instruction-size)/, "scripts/team の検査"],
];

const frontmatter = (text) => text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? null;
const field = (fm, name) => fm?.match(new RegExp(`^${name}:\\s*(.+)$`, "m"))?.[1]?.trim();
const items = (fm, name) =>
	[...(fm?.match(new RegExp(`^${name}:\\n((?:\\s+- .+\\n?)+)`, "m"))?.[1] ?? "").matchAll(/- "?([^"\n]+)"?/g)].map(
		(m) => m[1].trim(),
	);
/** ** と * だけを使う glob を正規表現にする */
export const globToRegExp = (glob) =>
	new RegExp(
		`^${glob
			.replace(/[.+^${}()|[\]\\]/g, "\\$&")
			.replace(/\*\*\/?/g, "\0")
			.replace(/\*/g, "[^/]*")
			.replace(/\0/g, "(?:.*/)?")
			.replace(/\(\?:\.\*\/\)\?$/, ".*")}$`,
	);
const count = (text) => text.trimEnd().split("\n").length;

/** tracked: リポジトリのファイルの一覧。today: 猶予の期限の判定に使う日付 */
export function checkInstructions(root, tracked, today = new Date()) {
	const problems = [];
	const report = (file, why) => problems.push(`${file}: ${why}`);
	const at = (...p) => path.join(root, ...p);
	const read = (file) => readFileSync(at(file), "utf8");
	const list = (dir) => (existsSync(at(dir)) ? readdirSync(at(dir)).sort() : []);

	const common = (file, limit) => {
		const text = read(file);
		if (count(text) > limit) report(file, `${count(text)} 行。上限は ${limit} 行`);
		const body = text.replace(/```[\s\S]*?```/g, (b) => b.replace(/[^\n]/g, " "));
		for (const m of body.replace(/`[^`\n]*`/g, "").matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)(?:#[^)]*)?\)/g))
			if (!existsSync(path.resolve(path.dirname(at(file)), m[1]))) report(file, `参照先が存在しない: ${m[1]}`);
		// コードブロックの中のコマンドも対象とする
		const targets = [
			...body.matchAll(
				/`((?:\.claude|\.codex|\.github|docs|scripts|app-expo|app-business|lp-consumer|infra|shared|catalog|api|e2e-[a-z]+)\/[^`\s]*)`/g,
			),
			...text.matchAll(/(?:^|[\s`"'(])(?:node|bash|python3) ((?:scripts|\.claude|\.codex)\/[\w./-]+)/g),
		].map((m) => m[1]);
		for (const target of new Set(targets)) {
			if (/[<>$…{}]|\.local\.|:\d+$/.test(target)) continue;
			const ok = target.includes("*")
				? tracked.some((t) => globToRegExp(target).test(t))
				: existsSync(at(target)) || existsSync(path.join(path.dirname(at(file)), target));
			if (!ok) report(file, `参照先が存在しない: ${target}`);
		}
		for (const m of text.matchAll(/`([\w./-]+\.(?:md|mjs|js|tsx?|sql|yml)):\d+/g))
			report(file, `行番号による参照は、変更で無効になる: ${m[1]}`);
		for (const [pattern, use] of RETIRED)
			if (pattern.test(text)) report(file, `廃止した名称がある: ${text.match(pattern)[0]} → ${use}`);
		for (const f of findStyle(text, "instruction")) report(`${file}:${f.line}`, `「${f.word}」 → ${f.use}`);
		return text;
	};

	const claude = common("CLAUDE.md", LIMITS.claude);
	let always = count(claude);
	for (const kind of KINDS)
		if (!new RegExp(`^\\|\\s*\\**${kind}\\**\\s*\\|`, "m").test(claude))
			report("CLAUDE.md", `種別の表に「${kind}」が無い（scripts/team/lib/brief.mjs の KINDS と一致させる）`);

	for (const name of list(".claude/rules").filter((n) => n.endsWith(".md"))) {
		const file = `.claude/rules/${name}`;
		const text = common(file, LIMITS.rules);
		const paths = items(frontmatter(text), "paths");
		if (ALWAYS_LOADED.has(name)) {
			always += count(text);
			if (frontmatter(text)) report(file, "起動時に読み込む規則に、paths を付けない");
			if (name === "decided.md") for (const p of checkDecidedMap(text)) report(file, p);
		} else if (!paths.length) report(file, "paths が無い。全員に毎回読み込まれるため、対象を限定する");
		for (const glob of paths)
			if (!tracked.some((t) => globToRegExp(glob).test(t))) report(file, `paths に一致するファイルが無い: ${glob}`);
	}
	if (!existsSync(at(".claude/rules/decided.md"))) report(".claude/rules/decided.md", "決着済みの事項の一覧が無い");
	if (always > LIMITS.always)
		report("CLAUDE.md と起動時に読み込む規則", `合計 ${always} 行。上限は ${LIMITS.always} 行`);

	const skills = list(".claude/skills").filter((n) => existsSync(at(".claude/skills", n, "SKILL.md")));
	for (const name of skills) {
		const file = `.claude/skills/${name}/SKILL.md`;
		const until = OVER_LIMIT_UNTIL[name];
		const text = common(file, until ? Infinity : LIMITS.skills);
		if (until && new Date(until) < today) report(file, `行数の上限の猶予（${until}）を過ぎている`);
		if (field(frontmatter(text), "name") !== name) report(file, "name がフォルダ名と一致しない");
		if (!field(frontmatter(text), "description")) report(file, "description が無い");
	}
	for (const name of list(".claude/agents").filter((n) => n.endsWith(".md"))) {
		const file = `.claude/agents/${name}`;
		const fm = frontmatter(common(file, LIMITS.agents));
		const id = name.replace(/\.md$/, "");
		if (field(fm, "name") !== id) report(file, "name がファイル名と一致しない");
		for (const key of ["description", "tools"]) if (!field(fm, key)) report(file, `${key} が無い`);
		if (JUDGES.includes(id) && /\b(?:Edit|Write|NotebookEdit)\b/.test(field(fm, "tools") ?? ""))
			report(file, "判定役に、書き込みの道具を渡さない");
		for (const s of items(fm, "skills")) if (!skills.includes(s)) report(file, `skills に存在しない名称がある: ${s}`);
	}
	for (const id of JUDGES)
		if (!existsSync(at(`.claude/agents/${id}.md`))) report(".claude/agents", `判定役の定義が無い: ${id}`);
	return { problems, always };
}
