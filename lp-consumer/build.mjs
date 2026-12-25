#!/usr/bin/env node
/*
#2194 【設計】一般向けサイト。依存パッケージを使わない静的なページで、アプリ本体（app-expo）のビルドと配信から分けている。
アプリの web 版は最初の表示に大きな JavaScript を読み込むため、紹介のページを同じビルドに含めると表示が遅くなる。

    node lp-consumer/build.mjs                dist/ に出力する
    node lp-consumer/build.mjs --serve 5295   出力して、手元で表示する

公開先は環境変数 SITE_URL・BUSINESS_URL・EVENTS_URL で渡す（src/config.mjs）。
言語は src/locales.mjs と src/messages/、画像の作り直しは scripts/。
*/
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { config } from "./src/config.mjs";
import { renderNotFound, renderPage, renderRobots, renderSitemap } from "./src/page.mjs";

const HERE = import.meta.dirname;
const DIST = join(HERE, "dist");
const read = (path) => readFileSync(join(HERE, path), "utf8");

/** 試験は、設定を変えたものを別のフォルダに出力する（e2e-business/tests/lp-consumer.spec.ts） */
export function build(out = DIST, overrides = {}) {
	rmSync(out, { recursive: true, force: true });
	mkdirSync(out, { recursive: true });
	cpSync(join(HERE, "public"), out, { recursive: true });
	const settings = { ...config, ...overrides };
	const pages = settings.locales.filter(({ messages }) => messages);
	for (const page of pages) {
		mkdirSync(join(out, page.path), { recursive: true });
		writeFileSync(join(out, page.path, "index.html"), renderPage(page, pages, settings));
		// 共有画像は、アプリと同じもの（scripts/og/build.mjs）を使う
		cpSync(join(HERE, `../app-expo/public/og/${page.locale}.jpg`), join(out, `og/${page.locale}.jpg`));
	}
	writeFileSync(join(out, "404.html"), renderNotFound(pages));
	writeFileSync(join(out, "robots.txt"), renderRobots(settings.siteUrl));
	if (settings.siteUrl) writeFileSync(join(out, "sitemap.xml"), renderSitemap(pages, settings.siteUrl));
	// 計測は、店舗向けサイトと同じファイルを使う
	cpSync(join(HERE, "../app-business/public/lp-measure.js"), join(out, "lp-measure.js"));
	writeFileSync(join(out, "style.css"), `${read("../app-business/app/tokens.css")}\n${read("src/style.css")}`);
	return out;
}

const TYPES = {
	".html": "text/html; charset=utf-8",
	".css": "text/css",
	".js": "text/javascript",
	".svg": "image/svg+xml",
	".webp": "image/webp",
	".jpg": "image/jpeg",
	".txt": "text/plain; charset=utf-8",
	".xml": "application/xml",
};
export function serve(port, root = DIST) {
	return createServer((request, response) => {
		const path = normalize(new URL(request.url, "http://localhost").pathname);
		const name = path.endsWith("/") ? `${path}index.html` : path;
		try {
			const body = readFileSync(join(root, name));
			response.writeHead(200, { "content-type": TYPES[extname(name)] ?? "application/octet-stream" }).end(body);
		} catch {
			response.writeHead(404, { "content-type": TYPES[".html"] }).end(readFileSync(join(root, "404.html")));
		}
	}).listen(port);
}

if (process.argv[1] === import.meta.filename) {
	console.log(build());
	const at = process.argv.indexOf("--serve");
	if (at > 0)
		serve(Number(process.argv[at + 1])).on("listening", () => console.log(`http://localhost:${process.argv[at + 1]}`));
}
