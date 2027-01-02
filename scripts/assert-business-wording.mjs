#!/usr/bin/env node
/**
 * 店向けの画面の文言に、業務で使わない言い方が入るのを止める（.claude/rules/business-app.md「文言と検査」）。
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
	[
		/(?:目印|矢印|旗印)?印(?=[をがはにのも、。」]|$)|(?:^|[^目矢])印[をがはに]/,
		"フラグ・確認用コード・チェック・アイコン",
		["矢印"],
	],
	[/持ち出[しす]/, "費用なら «自己負担額»、データなら «ダウンロード»", []],
	[/つまんで/, "ドラッグして", []],
	[/おごっ|おごり/, "無料", []],
	[/止める線/, "上限額", []],
	[/もう一度/, "再度", []],
	// 「料理の写真を選ぶと」は、紹介サイトで一般向けアプリの使い方を説明する文（#2238）
	[/選(?:んで|ぶと|び直|びます)/, "選択して・選択すると・選択し直す", ["お選び", "料理の写真を選ぶと"]],
	[/電話の ?AI/, "電話 AI", []],
	[/(?:空き|空席)待ち/, "キャンセル待ち", []],
	[/つな(?:げて|ぎます|ぐに)/, "連結・連携・接続", []],
	[
		/(?:^|[^お])店(?=[のをにがはでとへ、。])/,
		"店舗",
		[
			"喫茶店",
			"本店",
			"支店",
			"全店",
			"閉店",
			"開店",
			"来店",
			"退店",
			"入店",
			"他店",
			"飲食店",
			"系列店",
			"当店",
			"加盟店",
		],
	],
	[/いま(?=[のはでを、]|使|お使|開)/, "現在", []],
	[/さがす|さがし/, "検索", []],
	[/お店の画面/, "店舗管理画面", []],
	[/作り直/, "再発行・再作成", []],
	[/困っ(?:た|て)/, "ヘルプ・お困りの場合", []],
	[/番号が違/, "番号が正しくありません", []],
	[/受けました/, "受け付けました・承認しました", []],
	// 席割りの操作。請求や報酬の «月末で締め、» と、受付の «締め切り» は業務の用語
	[/締め(?!切|日|、)|締まる/, "席割りは «確定する»", []],
];
const TARGET = /^app-business\/app\/.*\.tsx?$/;
// words: 検索用の別名（店舗で使われる話し言葉を、わざと並べている）。dev/: 運営に見せない部品の見本
const SKIP = /\.(test|spec)\.tsx?$|\/dev\//;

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
		.replace(/\bwords: "[^"]*"/g, "")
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
		['retry: "もう一度お試しください"', 1],
		['hint: "卓を選ぶと表示します"', 1],
		['lead: "食べたい料理の写真を選ぶと、近くの飲食店が見つかるアプリです"', 0],
		['lead: "店の設定です"', 1],
		['lead: "お店に連絡します。閉店の30分前まで"', 0],
		['{ title: "連結する卓", words: "空席待ち" }', 0],
		['freeze: "この席割りで締める"', 1],
		['payout: "月末で締め、翌月に支払います。受付の締め切りは前日です"', 0],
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
console.error(
	`\n業務で使わない言い方が ${violations.length} 件あります。.claude/rules/business-app.md「文言と検査」を参照。`,
);
process.exit(1);
