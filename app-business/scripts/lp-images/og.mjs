#!/usr/bin/env node
/**
 * #2194 店舗向けサイトの共有画像（public/lp/og.jpg、1200×630）を作る。
 *
 *   node app-business/scripts/lp-images/og.mjs
 *
 * 右側は製品の画面を撮影した画像（public/lp/ledger-1180.webp）。見出しを変更した場合は、
 * features/lp/seo.ts の og:image:alt も同じ PR で変更する。
 * 書体は Noto Sans JP（OFL）を Google Fonts から取得し、リポジトリには置かない。
 * 環境変数 CHROMIUM: ブラウザーの実行ファイル
 */
import { readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const APP = path.resolve(import.meta.dirname, "../..");
const { chromium } = createRequire(path.join(APP, "../e2e-business/package.json"))("@playwright/test");
const OUT = path.join(APP, "public/lp/og.jpg");
const MAX_BYTES = 200 * 1024;
const dataUrl = async (file, type) =>
	`data:${type};base64,${(await readFile(path.join(APP, file))).toString("base64")}`;

const html = `<!doctype html><html lang="ja"><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;700;800&display=block">
<style>
	* { margin: 0; box-sizing: border-box }
	body { width: 1200px; height: 630px; overflow: hidden; position: relative; background: #f3f4f6; color: #111827; font-family: "Noto Sans JP" }
	.text { position: absolute; left: 64px; top: 60px; width: 560px }
	.brand { display: flex; align-items: center; gap: 16px; font-weight: 700; font-size: 28px; line-height: 1.3 }
	.brand img { width: 72px; height: 72px; border-radius: 14px; background: #fff }
	.brand small { display: block; font-size: 18px }
	h1 { margin-top: 84px; font-size: 54px; font-weight: 800; line-height: 1.4; white-space: nowrap }
	p { margin-top: 28px; font-size: 25px; line-height: 1.7; color: #374151 }
	.screen { position: absolute; left: 610px; top: 60px; width: 1000px; border: 1px solid #c4c8cf; border-radius: 14px }
</style>
<div class="text">
	<div class="brand"><img src="${await dataUrl("public/icons/icon-192.png", "image/png")}"><span><small>なに食べよ</small>予約台帳</span></div>
	<h1>予約が入るたび、<br>席を組み直す台帳。</h1>
	<p>電話・来店・ネットの予約を、<br>1つの画面で管理します。</p>
</div>
<img class="screen" src="${await dataUrl("public/lp/ledger-2240.webp", "image/webp")}">`;

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
try {
	const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
	await page.setContent(html, { waitUntil: "networkidle" });
	// 取得できない場合に代わりの書体で作らない
	if (
		!(await page.evaluate(() =>
			document.fonts.ready.then(() => document.fonts.check('800 54px "Noto Sans JP"', "台帳")),
		))
	)
		throw new Error("Noto Sans JP を読み込めません");
	await page.screenshot({ path: OUT, type: "jpeg", quality: 86 });
} finally {
	await browser.close();
}
const { size } = await stat(OUT);
if (size > MAX_BYTES) throw new Error(`og.jpg が ${MAX_BYTES / 1024}KB を超えています: ${Math.round(size / 1024)}KB`);
console.log(`og.jpg 1200x630 ${Math.round(size / 1024)}KB`);
