#!/usr/bin/env node
// 画面を計測し、数値で判定できる原則を検査する。
//   node scripts/team/measure-screen.mjs --url <URL> --surface consumer|business|analytics|site [--width 390] [--height 844] [--before <本番の URL>] [--no-dish <理由>]
// --before を指定すると、最初の画面の料理の面積が、本番を下回らないことも確認する。
// 設定・入力など、料理を表示しない画面では --no-dish に理由を書く。
import { openBrowser } from "./lib/browser.mjs";
import { BRAND, RULES, checkMetrics, measure } from "./lib/screen.mjs";

const arg = (name) =>
	process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : undefined;
if (!arg("url") || !RULES[arg("surface")]) {
	console.error(
		`使い方: node scripts/team/measure-screen.mjs --url <URL> --surface ${Object.keys(RULES).join("|")} [--width 390] [--height 844] [--before <本番の URL>]`,
	);
	process.exit(2);
}
const browser = await openBrowser();
const read = async (url) => {
	const page = await browser.newPage({
		viewport: { width: Number(arg("width") ?? 390), height: Number(arg("height") ?? 844) },
	});
	await page.goto(url, { waitUntil: "networkidle", timeout: 45000 });
	const result = await page.evaluate(measure, BRAND);
	await page.close();
	return result;
};
let after, before;
try {
	after = await read(arg("url"));
	before = arg("before") ? await read(arg("before")) : undefined;
} finally {
	await browser.close();
}
const noDish = arg("no-dish");
console.log(JSON.stringify({ after, before, no_dish: noDish }, null, 2));
if (before && !before.dishShare && !noDish)
	console.log('確認: 本番の画面に、料理の画像の識別子（data-media="dish"）が無い。料理の面積は、画像で比較する');
const rule = RULES[arg("surface")];
const problems = checkMetrics(after, noDish ? { ...rule, dishInFirstView: false } : rule, {
	minDishShare: before?.dishShare,
});
if (problems.length) {
	console.error(`measure-screen: 不合格 ${problems.length} 件\n${problems.map((p) => `  - ${p}`).join("\n")}`);
	process.exit(1);
}
console.log("measure-screen: 合格");
