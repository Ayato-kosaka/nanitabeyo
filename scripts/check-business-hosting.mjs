// #2197 店向けの web の «配信の決まり» を、実際に HTTP で叩いて確かめる。
//
//   node scripts/check-business-hosting.mjs --config app-business/build/firebase.json            手元で配信して確かめる
//   node scripts/check-business-hosting.mjs --config … --serve 5290                              配信したまま待つ（e2e 用）
//   node scripts/check-business-hosting.mjs --config … --base-url https://<サイト>.web.app       配った後の本物を確かめる
//
// 【設計】同じ確認を PR（手元）と配信の直後（本物）の両方で走らせる。手元の配信は firebase-tools の中で
// 使われているのと同じもの（superstatic）だが、同じキーのヘッダが重なったときの順番など、
// 本物と一致すると約束されていない所がある。だから firebase.json では規則を重ねず、本物でも確かめる。

import { readFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function serve(configPath, port) {
	const [site] = JSON.parse(readFileSync(configPath, "utf8")).hosting;
	const require = createRequire(createRequire(join(ROOT, "package.json")).resolve("firebase-tools/package.json"));
	const { default: superstatic } = require("superstatic");
	const app = superstatic({
		cwd: dirname(resolve(configPath)),
		config: { ...site, rewrites: site.rewrites.filter((rule) => !rule.run) },
		compression: true,
	});
	const server = http.createServer((request, response) => {
		if (request.url.startsWith("/v1/")) {
			response.writeHead(503, { "content-type": "application/json" });
			response.end(JSON.stringify({ code: "NO_API", message: "この配信では API へ中継しません" }));
			return;
		}
		app(request, response, () => response.writeHead(500).end());
	});
	return new Promise((done) => server.listen(port, "127.0.0.1", () => done(server)));
}

async function check(baseUrl, configPath) {
	const [site] = JSON.parse(readFileSync(configPath, "utf8")).hosting;
	const isProduction = !JSON.stringify(site.headers.find((rule) => rule.source === "**")).includes("noindex");
	const embedAncestors = /frame-ancestors ([^;"]+)/.exec(
		JSON.stringify(site.headers.find((rule) => rule.source === "/embed/**")),
	)[1];
	const failures = [];
	let count = 0;
	const expect = (label, actual, wanted) => {
		count += 1;
		const ok = wanted instanceof RegExp ? wanted.test(actual ?? "") : actual === wanted;
		if (!ok) failures.push(`${label}\n     期待: ${wanted}\n     実際: ${actual}`);
	};
	const get = async (path) => {
		const response = await fetch(new URL(path, baseUrl), { redirect: "manual" });
		return { status: response.status, header: (name) => response.headers.get(name), body: await response.text() };
	};

	const shell = readFileSync(join(dirname(configPath), site.public, "__spa-fallback.html"), "utf8");
	const page = async (path, { noindex, isShell, cache = "no-cache", ancestors = "'none'", referrer }) => {
		const { status, header, body } = await get(path);
		expect(`${path} の状態`, status, 200);
		expect(`${path} は ${isShell ? "画面の殻" : "その道の HTML"}`, String(body === shell), String(isShell));
		expect(`${path} の Cache-Control`, header("cache-control"), cache);
		expect(`${path} の noindex`, header("x-robots-tag"), noindex || !isProduction ? "noindex" : null);
		expect(`${path} の nosniff`, header("x-content-type-options"), "nosniff");
		expect(`${path} の Referrer-Policy`, header("referrer-policy"), referrer ?? "strict-origin-when-cross-origin");
		const csp = header("content-security-policy") ?? "";
		expect(`${path} を埋め込める相手`, /frame-ancestors ([^;]+)$/.exec(csp)?.[1], ancestors);
		expect(
			`${path} の CSP に unsafe-inline のスクリプトが無い`,
			/script-src ([^;]+)/.exec(csp)?.[1],
			/^'self' (?!.*unsafe)/,
		);
		expect(`${path} に X-Frame-Options が無い`, header("x-frame-options"), null);
	};

	await page("/", { isShell: false });
	await page("/pricing", { isShell: false });
	await page("/login", { isShell: false });
	await page("/r/sample-store", { isShell: true });
	for (const path of ["/app", "/app/demo/ledger", "/app/org/members", "/account/password", "/ops", "/ops/reviews"]) {
		await page(path, { isShell: true, noindex: true });
	}
	// URL の中に合言葉が入る道。外へ参照元として渡さない
	for (const path of ["/invite/token", "/auth/callback", "/m/token", "/pay/token"]) {
		await page(path, { isShell: true, noindex: true, referrer: "no-referrer" });
	}
	await page("/embed/c/connection", {
		isShell: true,
		noindex: true,
		cache: "no-store",
		ancestors: embedAncestors,
		referrer: "no-referrer",
	});

	for (const path of ["/no-such-page", "/pricing/no-such-page", ...(isProduction ? ["/dev/ui"] : [])]) {
		expect(`${path} は 404`, (await get(path)).status, 404);
	}
	const slash = await get("/pricing/");
	expect("/pricing/ は末尾の / を外して送り直す", `${slash.status} ${slash.header("location")}`, /^301 .*\/pricing$/);

	const sw = await get("/sw.js");
	expect("/sw.js の状態", sw.status, 200);
	expect("/sw.js を保存させない（古い画面が端末に残り続ける）", sw.header("cache-control"), "no-cache");

	const asset = /(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/.exec(shell)?.[1];
	const script = await get(asset);
	expect(`${asset} の状態`, script.status, 200);
	expect(`${asset} の Cache-Control`, script.header("cache-control"), "public, max-age=31536000, immutable");
	expect(`${asset}.map は配らない`, (await get(`${asset}.map`)).status, 404);

	console.log(`${baseUrl}（${isProduction ? "本番" : "開発"}の決まり）: ${count - failures.length} / ${count}`);
	for (const failure of failures) console.error(`  ❌ ${failure}`);
	return failures.length === 0;
}

const argv = process.argv.slice(2);
const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const configPath = option("--config");
if (!configPath) {
	console.error("--config <render-business-hosting-config.mjs の出力> が要ります");
	process.exit(2);
}
if (option("--serve")) {
	await serve(configPath, Number(option("--serve")));
	console.log(`http://127.0.0.1:${option("--serve")}`);
} else {
	const server = option("--base-url") ? null : await serve(configPath, 0);
	const ok = await check(option("--base-url") ?? `http://127.0.0.1:${server.address().port}`, configPath);
	server?.close();
	process.exitCode = ok ? 0 : 1;
}
