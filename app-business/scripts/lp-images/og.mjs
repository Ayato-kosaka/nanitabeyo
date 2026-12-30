#!/usr/bin/env node
/**
 * #2194 店舗向けサイトの共有画像（public/lp/og.jpg、1200×630）を作る。
 *
 *   node app-business/scripts/lp-images/og.mjs
 *
 * サイトの最初の画面と同じ見出し・画像・書体を使う。見出しを変更した場合は、features/lp/seo.ts の OG_ALT も同じ PR で変更する。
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
	`data:${type};base64,${(await readFile(path.join(APP, "public/lp", file))).toString("base64")}`;

const html = `<!doctype html><html lang="ja"><meta charset="utf-8">
<style>
	@font-face { font-family: LP; font-weight: 900; src: url(${await dataUrl("noto-sans-jp-900.woff2", "font/woff2")}) }
	* { margin: 0; box-sizing: border-box }
	body { width: 1200px; height: 630px; overflow: hidden; position: relative; background: #f99d86; color: #231816; font: 900 24px/1.4 LP }
	.brand { position: absolute; left: 56px; top: 48px; display: flex; align-items: center; gap: 12px; padding: 8px 24px 8px 12px; border-radius: 99px; background: #fff; font-size: 28px }
	.brand img { width: 56px }
	.brand span { padding: 0 14px; border: 2px solid #f05537; border-radius: 99px; color: #f05537; font-size: 18px }
	h1 { position: absolute; left: 56px; top: 168px; color: #fff; font-size: 52px; line-height: 1.42; white-space: nowrap }
	h1 em { display: inline-block; margin: 8px 0 0 -4px; padding: 0 16px; border-radius: 16px; background: #fff; color: #f05537; font-style: normal }
	.kind { position: absolute; left: 56px; top: 460px; font-size: 26px }
	img { position: absolute }
	.brand img { position: static }
	.screen { left: 860px; top: 60px; width: 620px; border: 11px solid #231816; border-radius: 24px }
	.dishes { left: 660px; top: 26px; width: 470px }
	.guest { left: 640px; bottom: -8px; height: 230px }
	.owner { left: 1010px; bottom: -8px; height: 260px }
</style>
<div class="brand"><img src="${await dataUrl("icon.webp", "image/webp")}">なに食べよ<span>ビジネス</span></div>
<h1>料理から決めるアプリ<br>「なに食べよ」に、<br><em>お店を無料で掲載</em></h1>
<p class="kind">飲食店向け<br>ビジネスプロフィール・予約台帳</p>
<img class="screen" src="${await dataUrl("screen-ledger-small.webp", "image/webp")}">
<img class="dishes" src="${await dataUrl("app-dishes.webp", "image/webp")}">
<img class="guest" src="${await dataUrl("person-guest.svg", "image/svg+xml")}">
<img class="owner" src="${await dataUrl("person-cook.svg", "image/svg+xml")}">`;

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
try {
	const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
	await page.setContent(html, { waitUntil: "load" });
	// 取得できない場合に代わりの書体で作らない
	const isLoaded = await page.evaluate(() =>
		document.fonts.ready.then(() => document.fonts.check("900 52px LP", "台帳")),
	);
	if (!isLoaded) throw new Error("書体を読み込めません");
	await page.screenshot({ path: OUT, type: "jpeg", quality: 86 });
} finally {
	await browser.close();
}
const { size } = await stat(OUT);
if (size > MAX_BYTES) throw new Error(`og.jpg が ${MAX_BYTES / 1024}KB を超えています: ${Math.round(size / 1024)}KB`);
console.log(`og.jpg 1200x630 ${Math.round(size / 1024)}KB`);
