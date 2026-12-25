#!/usr/bin/env node
// オーナーへの通知を起動する。検査に合格した本文だけを渡す。workflow の入力は公開され、取り消せないためである。
//   node scripts/team/notify.mjs --issue <子の番号> --key <出来事の識別子> --body-file <本文> [--dry-run]
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gh } from "./lib/github.mjs";

const arg = (name) => process.argv[process.argv.indexOf(`--${name}`) + 1];
const has = (name) => process.argv.includes(`--${name}`);
const fail = (message) => {
	console.error(message);
	process.exit(1);
};
if (!has("issue") || !has("key") || !has("body-file")) {
	console.error(
		"使い方: node scripts/team/notify.mjs --issue <子の番号> --key <識別子> --body-file <本文> [--dry-run]",
	);
	process.exit(2);
}
if (!/^\d+$/.test(arg("issue"))) fail("issue: 番号で指定する");
if (!/^[A-Za-z0-9._:-]+$/.test(arg("key"))) fail("key: 英数字と . _ : - だけで指定する");
const body = readFileSync(arg("body-file"), "utf8");
if (!/^【(?:判断|完了)】/.test(body))
	fail("通知するのは、オーナーの対応が必要な場合（【判断】）と、依頼が完了した場合（【完了】）だけとする");
const check = spawnSync(
	process.execPath,
	[fileURLToPath(new URL("check-public-text.mjs", import.meta.url)), "--notice", arg("body-file")],
	{ encoding: "utf8" },
);
if (check.status !== 0) fail(`本文が不合格のため、起動しない\n${check.stderr}`);
process.stdout.write(check.stdout);
if (has("dry-run")) console.log("notify: 検査に合格した（起動は省略）");
else {
	gh("actions/workflows/notify-owner.yml/dispatches", {
		method: "POST",
		fields: { ref: "main", "inputs[issue]": arg("issue"), "inputs[body]": body, "inputs[dedupe-key]": arg("key") },
	});
	console.log(
		`notify: 起動した（チケット ${arg("issue")}、識別子 ${arg("key")}）。投稿されたことを、チケットのコメントで確認する`,
	);
}
