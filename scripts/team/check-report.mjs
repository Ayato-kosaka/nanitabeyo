#!/usr/bin/env node
// 提出資料を、送信の前に検査する。manifest の項目は lib/report.mjs の checkReport を参照する。
//   node scripts/team/check-report.mjs <manifest.json>
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FLOWS, checkReport, screensOf } from "./lib/report.mjs";

if (!process.argv[2]) {
	console.error("使い方: node scripts/team/check-report.mjs <manifest.json>");
	process.exit(2);
}
const root = fileURLToPath(new URL("../../", import.meta.url));
const manifest = JSON.parse(readFileSync(process.argv[2], "utf8"));
const base = path.dirname(path.resolve(process.argv[2]));
const known =
	manifest.kind === "受け入れ資料" && FLOWS[manifest.surface]
		? screensOf(manifest.surface, (f) => readFileSync(path.join(root, f), "utf8"))
		: [];
const duration = (video) => {
	try {
		return Number(
			execFileSync(
				"ffprobe",
				["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path.resolve(base, video)],
				{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
			),
		);
	} catch {
		return 0;
	}
};
const problems = checkReport(manifest, readFileSync(path.resolve(base, manifest.report), "utf8"), { known, duration });
if (problems.length) {
	console.error(`${problems.map((p) => `- ${p}`).join("\n")}\n不合格: ${problems.length} 件`);
	process.exit(1);
}
console.log(
	`check-report: 合格（画面 ${manifest.screens?.length ?? 0} 件、指摘 ${manifest.feedback?.length ?? 0} 件、録画 ${manifest.scenes?.length ?? 0} 本）`,
);
