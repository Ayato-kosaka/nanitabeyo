#!/usr/bin/env node
// 指示書（CLAUDE.md、.claude/**）の行数・参照先・廃止した名称・用語・決着済みの事項の対応を検査する。
//   node scripts/team/assert-instructions.mjs [ルート]
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkInstructions } from "./lib/instructions.mjs";

const root = path.resolve(process.argv[2] ?? fileURLToPath(new URL("../../", import.meta.url)));
const tracked = execFileSync("git", ["-C", root, "ls-files", "-co", "--exclude-standard"], {
	encoding: "utf8",
	maxBuffer: 1 << 28,
})
	.split("\n")
	.filter(Boolean);
const { problems, always } = checkInstructions(root, tracked);
if (problems.length) {
	console.error(
		`${problems.map((p) => (process.env.GITHUB_ACTIONS ? `::error::${p}` : `- ${p}`)).join("\n")}\n不合格: ${problems.length} 件`,
	);
	process.exit(1);
}
console.log(`assert-instructions: 合格（起動時に読み込む行数 ${always}）`);
