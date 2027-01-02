/**
 * #2197 直書きの色と «どこかで見た既製品» の見た目を落とす検査。1 件でも出たら終了コード 1。
 *
 *   node scripts/assert-design-tokens.mjs [ディレクトリ]
 *
 * 【設計】気をつけるだけでは、作る人が増えた分だけ画面ごとに色と丸みがずれていく。
 * Tailwind の既定の色・影・丸みは app.css で消してあり、ここでは «それでも書ける» ものを拾う。
 * 外せない理由がある行は、行末に `design-ok: 理由` を書く。
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const RULES = [
	["直書きの色", /#[0-9a-fA-F]{3,8}\b(?![\w-])/, "tokens.css の役割の名前を使う"],
	["直書きの色", /\b(?:rgba?|hsla?|oklch|oklab)\(/, "tokens.css の役割の名前を使う"],
	["グラデーション", /(?:linear|radial|conic)-gradient\(|\bbg-(?:linear|radial|conic|gradient)-/, "単色の面にする"],
	["紫・藍", /\b(?:bg|text|border|from|to|via|ring)-(?:indigo|violet|purple|fuchsia)-/, "役割の名前を使う"],
	["絵文字", /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/u, "lucide-react の印か、文字だけにする"],
	[
		"端だけの色の棒",
		/border-(?:left|top):\s*[3-9]px|\bborder-[lts]-(?:[3-9]|\[[3-9]px\])/,
		"全周の 1px か、余白で区切る",
	],
	["すりガラス", /backdrop-filter|\bbackdrop-blur/, "不透明の面 + 1px の線"],
	["細い字", /font-weight:\s*[123]00\b|\bfont-(?:thin|extralight|light)\b/, "400 と 700"],
	["詰めた字間", /letter-spacing:\s*-|\btracking-(?:tight|tighter)\b/, "日本語は詰めない"],
	["繰り返す動き", /animation:[^;]*\binfinite\b|\banimate-(?:pulse|spin|bounce|ping)\b/, "出てくる物と同じ形の灰の面"],
	["遅い動き", /\bduration-(?:[4-9]\d\d|\d{4,})\b|(?:transition|animation)[^;]*\b(?:[4-9]\d\d|\d{4,})ms/, "300ms まで"],
	["12px より小さい文字", /\btext-\[(?:[0-9]|1[01])px\]/, "text-badge（11px）は印の中だけ"],
	[
		"44px より小さい押す所",
		/<(?:button|IconButton)[^>]*\bclassName="[^"]*\bh-(?:[4-9]|10)\b(?![^"]*after:)/,
		"size-tap / min-h-tap",
	],
];

// 値の置き場所と、検査そのもの。店舗向けサイトは配色・字間の規則の対象外（.claude/rules/site.md）で、値を site.css にまとめている
const EXCLUDED = [/tokens\.css$/, /\.test\.tsx?$/, /lp[\\/]site[\\/]site\.css$/];
const root = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, "../app"));

async function* walk(directory) {
	for (const entry of await readdir(directory, { withFileTypes: true })) {
		const file = path.join(directory, entry.name);
		if (entry.isDirectory()) yield* walk(file);
		else if (/\.(?:tsx?|css|html)$/.test(entry.name) && !EXCLUDED.some((pattern) => pattern.test(file))) yield file;
	}
}

const found = [];
for await (const file of walk(root)) {
	const lines = (await readFile(file, "utf8")).split("\n");
	lines.forEach((line, index) => {
		if (line.includes("design-ok:")) return;
		// コメントは見ない（Issue の番号 #2194 が色に見える・注意の印を使う）
		const target = /^\s*(?:\/?\*|\{\/\*)/.test(line) ? "" : line.replace(/(^|\s)\/\/.*$/, "$1");
		for (const [name, pattern, fix] of RULES) {
			if (pattern.test(target))
				found.push({ file: path.relative(process.cwd(), file), line: index + 1, name, fix, text: line.trim() });
		}
	});
}
for (const { file, line, name, fix, text } of found) {
	console.log(`${file}:${line}  ${name} — ${fix}\n    ${text.slice(0, 140)}`);
}
console.log(found.length === 0 ? "design tokens: 0 件" : `design tokens: ${found.length} 件`);
process.exit(found.length === 0 ? 0 : 1);
