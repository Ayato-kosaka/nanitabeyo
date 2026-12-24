#!/usr/bin/env node
/**
 * 店向けの画面の文言に、業務で使わない言い方が入るのを止める（CLAUDE.md「業務文書の用語・文体で書く」）。
 *
 *   node scripts/assert-business-wording.mjs            文言のファイルを検査する
 *   node scripts/assert-business-wording.mjs --selftest 検査が働いていることを確かめる
 *
 * 見るのは «利用者に見える文字» だけ（文字列と JSX の文）。コメントは見ない。
 * オーナーに指摘された言葉は、直したときにここへも足す。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const RULES = [
	[/(?:目印|矢印|旗印)?印(?=[をがはにのも、。」]|$)|(?:^|[^目矢])印[をがはに]/, "フラグ・確認用コード・チェック・アイコン", ["矢印"]],
	[/持ち出[しす]/, "費用なら «自己負担額»、データなら «ダウンロード»", []],
	[/つまんで/, "ドラッグして", []],
	[/おごっ|おごり/, "無料", []],
	[/止める線/, "上限額", []],
];
const TARGET = /^app-business\/app\/.*\.tsx?$/;
const SKIP = /\.(test|spec)\.tsx?$/;

/** 行コメントとブロックコメントを空白にする（行番号は変えない）。文字列の中の // は残す */
function stripComments(source) {
	return source.replace(
		/("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
		(whole, literal) => literal ?? whole.replace(/[^\n]/g, " "),
	);
}

export function findWording(source) {
	const found = [];
	stripComments(source)
		.split("\n")
		.forEach((line, index) => {
			for (const [pattern, use, allowed] of RULES) {
				const text = allowed.reduce((rest, word) => rest.replaceAll(word, ""), line);
				const hit = text.match(pattern);
				if (hit) found.push({ line: index + 1, word: hit[0], use, text: line.trim() });
			}
		});
	return found;
}

if (process.argv.includes("--selftest")) {
	const cases = [
		['consent: "使ってよい写真か確かめて、印を付けてください"', 1],
		['site: "公式サイトに目印が見つかりませんでした"', 1],
		['hint: "つまんで動かします"', 1],
		['hint: "矢印を押します"', 0],
		["// 印を付ける", 0],
		["/* 目印を\n置く */ const a = 1;", 0],
		['print: "印刷する"', 0],
		['url: "https://example.com/印を"', 1],
	];
	const failed = cases.filter(([source, count]) => findWording(source).length !== count);
	if (failed.length) {
		console.error("自己テストが失敗しました:", failed);
		process.exit(1);
	}
	console.log(`assert-business-wording: 自己テスト ${cases.length} 件 OK`);
	process.exit(0);
}

const files = execFileSync("git", ["ls-files", "app-business/app"], { encoding: "utf8", maxBuffer: 1 << 26 })
	.split("\n")
	.filter((file) => TARGET.test(file) && !SKIP.test(file) && existsSync(file));
const violations = files.flatMap((file) =>
	findWording(readFileSync(file, "utf8")).map((violation) => ({ file, ...violation })),
);
if (violations.length === 0) {
	console.log(`assert-business-wording: OK（${files.length} ファイル）`);
	process.exit(0);
}
for (const { file, line, word, use, text } of violations)
	console.error(`${file}:${line} «${word}» → ${use}\n    ${text}`);
console.error(`\n業務で使わない言い方が ${violations.length} 件あります。CLAUDE.md「業務文書の用語・文体で書く」を参照。`);
process.exit(1);
