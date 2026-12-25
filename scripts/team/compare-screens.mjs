#!/usr/bin/env node
// 比較画像と、オーナーへ示す比較のページを作成する。出力先は $NB_PRIVATE_DIR/compare とし、リポジトリの中には保存しない。
//   node scripts/team/compare-screens.mjs --name <名前> --after <画像> [--before <本番の画像>] [--reference <基準画面の画像> ...]
//        [--link <参考にした画面の URL> ...] [--improvement <基準画面との差> ...] [--title <画面の名称>] [--width 390]
// 標準出力:
//   three  本番・基準画面・変更後を同じ幅で並べた画像
//   blinds  基準画面ごとに 2 枚の、名称を伏せた画像 [{ reference, blind, changed }]。基準画面と変更後を A・B とし、左右を入れ替える
//           changed は、A・B のうち変更後である側。判定役には渡さない
//   difference  本番と変更後の画素の差の割合（本番を指定し、寸法が同じ場合）。対象外の画面では 0 とする
//   page  非公開のページの HTML。画像を埋め込み、参考にした画面へのリンクを付ける
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openBrowser } from "./lib/browser.mjs";

const all = (name) => process.argv.flatMap((a, i) => (a === `--${name}` ? [process.argv[i + 1]] : []));
const [name] = all("name"),
	[after] = all("after"),
	[before] = all("before"),
	references = all("reference"),
	links = all("link"),
	improvements = all("improvement");
const width = Number(all("width")[0] ?? 390);
const fail = (message) => {
	console.error(message);
	process.exit(2);
};
const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const dir = process.env.NB_PRIVATE_DIR && path.resolve(process.env.NB_PRIVATE_DIR, "compare");
if (!dir || `${dir}${path.sep}`.startsWith(root + path.sep))
	fail("NB_PRIVATE_DIR に、リポジトリの外のフォルダを指定する。基準画面を含む画像は公開しない");
if (!name || /[^\w.-]/.test(name) || !after) fail("--name（英数字）と --after が必要である");
if (!before && !references.length) fail("--before と --reference の両方が無い。比較の対象を 1 つ以上指定する");
if (references.length && !links.length) fail("--link が無い。基準画面を示すときは、参考にした画面へのリンクを付ける");
if (links.some((l) => !/^https:\/\//.test(l))) fail("--link は https:// で始まる URL とする");

const type = (f) => (/\.jpe?g$/i.test(f) ? "jpeg" : /\.webp$/i.test(f) ? "webp" : "png");
const load = (f) => `data:image/${type(f)};base64,${readFileSync(f).toString("base64")}`;
const src = { after: load(after), before: before && load(before), references: references.map(load) };
const escape = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const columns = [
	...(src.before ? [["本番", src.before]] : []),
	...src.references.map((s, i) => [`基準画面${references.length > 1 ? ` ${i + 1}` : ""}`, s]),
	["変更後", src.after],
];
const sheet = (list) =>
	`<body style="margin:0;padding:24px;background:#fff;font:700 18px sans-serif;display:flex;gap:24px;align-items:flex-start;width:max-content">${list.map(([t, s]) => `<div><div style="margin-bottom:8px">${t}</div><img src="${s}" style="width:${width}px;border:1px solid #ddd"></div>`).join("")}`;
// 1 枚目の左右は、名前と画像から決める。同じ入力では同じ結果になり、判定役は推測できない
const flip = (key) =>
	createHash("sha256")
		.update(key + src.after)
		.digest()[0] %
		2 ===
	0;

mkdirSync(dir, { recursive: true });
const out = {};
const browser = await openBrowser();
try {
	const page = await browser.newPage();
	const shoot = async (list, file) => {
		// 画像の数に合わせた幅とする。右側に空白が残ると、判定役が見る画像が縮小される
		await page.setViewportSize({ width: (width + 26) * list.length + 48, height: 900 });
		await page.setContent(sheet(list));
		await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
		writeFileSync(path.join(dir, file), await page.screenshot({ fullPage: true }));
		return path.join(dir, file);
	};
	out.three = await shoot(columns, `${name}.png`);
	out.blinds = [];
	for (const [i, image] of src.references.entries()) {
		const first = flip(`${name}-${i + 1}`) ? "A" : "B";
		for (const [n, changed] of [first, first === "A" ? "B" : "A"].entries()) {
			const pair = changed === "A" ? [src.after, image] : [image, src.after];
			const list = [
				["A", pair[0]],
				["B", pair[1]],
			];
			const blind = await shoot(list, `${name}-blind-${i + 1}-${n + 1}.png`);
			out.blinds.push({ reference: references[i], blind, changed });
		}
	}
	if (src.before)
		out.difference = await page.evaluate(
			async ([a, b]) => {
				const pixels = async (url) => {
					const image = new Image();
					image.src = url;
					await image.decode();
					const canvas = Object.assign(document.createElement("canvas"), {
						width: image.naturalWidth,
						height: image.naturalHeight,
					});
					const context = canvas.getContext("2d");
					context.drawImage(image, 0, 0);
					return {
						size: `${canvas.width}×${canvas.height}`,
						data: context.getImageData(0, 0, canvas.width, canvas.height).data,
					};
				};
				const [x, y] = [await pixels(a), await pixels(b)];
				if (x.size !== y.size) return `寸法が異なる（${x.size}、${y.size}）`;
				let changed = 0;
				for (let i = 0; i < x.data.length; i += 4)
					if ([0, 1, 2].some((k) => Math.abs(x.data[i + k] - y.data[i + k]) > 8)) changed++;
				return Number((changed / (x.data.length / 4)).toFixed(5));
			},
			[src.before, src.after],
		);
} finally {
	await browser.close();
}
out.page = path.join(dir, `${name}.html`);
const title = escape(all("title")[0] ?? name);
writeFileSync(
	out.page,
	`<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>${title}</title>
<style>body{margin:0;padding:16px;font:16px/1.7 system-ui,sans-serif;color:#1b1b1b;background:#fff}.row{display:flex;gap:16px;overflow-x:auto;align-items:flex-start}figure{margin:0;flex:0 0 min(${width}px,78vw)}figcaption{font-weight:700;margin-bottom:6px}img{width:100%;border:1px solid #ddd}</style>
<h1>${title}</h1><p>目的: 本番・基準画面・変更後の比較。対象範囲: この画面だけ。所要時間: 約 1 分。修正が必要な箇所がある場合だけ、チャットまたは子チケットでお知らせください</p>
<div class="row">${columns.map(([t, s]) => `<figure><figcaption>${t}</figcaption><img src="${s}" alt="${t}の画面"></figure>`).join("")}</div>
${links.length ? `<h2>参考にした画面</h2><ul>${links.map((l) => `<li><a href="${escape(l)}">${escape(l)}</a></li>`).join("")}</ul>` : ""}
${improvements.length ? `<h2>基準画面との差（改善点）</h2><ul>${improvements.map((t) => `<li>${escape(t)}</li>`).join("")}</ul>` : ""}</html>\n`,
);
console.log(JSON.stringify(out, null, 2));
