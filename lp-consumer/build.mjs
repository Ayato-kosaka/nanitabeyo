#!/usr/bin/env node
/*
#2194 【設計】一般向けサイト。依存パッケージを使わない静的な 1 ページで、アプリ本体（app-expo）のビルドと配信から分けている。
アプリの web 版は最初の表示に大きな JavaScript を読み込むため、紹介のページを同じビルドに含めると表示が遅くなる。

    node lp-consumer/build.mjs            dist/ に出力する
    node lp-consumer/build.mjs --serve 5295   出力して、手元で表示する

公開先は環境変数 SITE_URL・BUSINESS_URL で渡す（src/config.mjs）。画像の作り直しは scripts/。
*/
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { config } from "./src/config.mjs";
import { renderPage } from "./src/page.mjs";

const HERE = import.meta.dirname;
const DIST = join(HERE, "dist");
const read = (path) => readFileSync(join(HERE, path), "utf8");

/** 試験は、設定を変えたものを別のフォルダに出力する（e2e-business/tests/lp-consumer.spec.ts） */
export function build(out = DIST, overrides = {}) {
	rmSync(out, { recursive: true, force: true });
	mkdirSync(out, { recursive: true });
	cpSync(join(HERE, "public"), out, { recursive: true });
	writeFileSync(join(out, "index.html"), renderPage({ ...config, ...overrides }));
	writeFileSync(join(out, "style.css"), `${read("../app-business/app/tokens.css")}\n${read("src/style.css")}`);
	return out;
}

const TYPES = {
	".html": "text/html; charset=utf-8",
	".css": "text/css",
	".js": "text/javascript",
	".svg": "image/svg+xml",
	".webp": "image/webp",
};
export function serve(port, root = DIST) {
	return createServer((request, response) => {
		const path = normalize(new URL(request.url, "http://localhost").pathname);
		const name = path.endsWith("/") ? `${path}index.html` : path;
		try {
			const body = readFileSync(join(root, name));
			response.writeHead(200, { "content-type": TYPES[extname(name)] ?? "application/octet-stream" }).end(body);
		} catch {
			response.writeHead(404).end();
		}
	}).listen(port);
}

if (process.argv[1] === import.meta.filename) {
	console.log(build());
	const at = process.argv.indexOf("--serve");
	if (at > 0)
		serve(Number(process.argv[at + 1])).on("listening", () => console.log(`http://localhost:${process.argv[at + 1]}`));
}
