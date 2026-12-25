// render-business-hosting-config.mjs と firebase.json の自己テスト（ビルド不要・数百ミリ秒）。
//   node --test scripts/test-business-hosting-config.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { SPA_REWRITES } from "../app-business/scripts/serve-dist.mjs";
import { DEV_SITE, inlineScriptHashes, renderSite } from "./render-business-hosting-config.mjs";

const firebase = JSON.parse(readFileSync(new URL("../firebase.json", import.meta.url), "utf8"));
const base = firebase.hosting.find((site) => site.site === DEV_SITE);
const options = { target: "development", supabaseUrl: "https://abc.supabase.co", hashes: ["'sha256-x'"] };
const production = { ...options, target: "production", site: "example-business" };
const text = (site) => JSON.stringify(site);

test("戻し先の道は、手元の配信（app-business/scripts/serve-dist.mjs）と同じ", () => {
	const spa = base.rewrites.filter((rule) => rule.destination === "/__spa-fallback.html").map((rule) => rule.source);
	assert.deepEqual(spa, SPA_REWRITES);
});

test("ソースマップは定義の段階でも配らない", () => {
	assert.ok(base.ignore.includes("**/*.map"));
});

test("埋め込みを許す相手が無ければ、どこにも埋め込めない", () => {
	assert.equal(text(renderSite(base, options)).match(/frame-ancestors 'none'/g).length, 2);
});

test("許した相手は /embed/** だけに効く", () => {
	const site = renderSite(base, { ...options, embedAncestors: "https://pos.example" });
	const allowed = site.headers.filter((rule) => text(rule).includes("https://pos.example"));
	assert.deepEqual(
		allowed.map((rule) => rule.source),
		["/embed/**"],
	);
});

test("本番は、本番の API を向き、開発用の道を持たず、開発用のサイトへは出せない", () => {
	const site = renderSite(base, production);
	assert.equal(site.site, "example-business");
	assert.ok(!text(site).includes("api-development") && !text(site).includes("/dev/**"));
	assert.throws(() => renderSite(base, { ...production, site: undefined }), /BUSINESS_HOSTING_SITE/);
	assert.throws(() => renderSite(base, { ...production, site: DEV_SITE }), /開発用と同じ/);
	assert.ok(text(renderSite(base, options)).includes("api-development"), "元の定義を書き換えていない");
});

test("通話の音声は、同じ環境の API へだけつなげる。埋め込みの画面からはつなげない", () => {
	for (const [settings, service] of [
		[options, "api-development"],
		[production, "api-production"],
	]) {
		const lines = renderSite(base, settings).headers.flatMap(({ source, headers }) =>
			headers.flatMap(({ value }) => (value.match(/wss:\/\/api-[^ ;]+/g) ?? []).map((line) => [source, line])),
		);
		assert.deepEqual(lines, [["!/@(embed|v1)/**", `wss://${service}-386582543095.asia-northeast1.run.app`]]);
	}
});

test("値の形が違うものを CSP へ混ぜない", () => {
	for (const supabaseUrl of [
		"",
		"http://abc.supabase.co",
		"https://abc.supabase.co/rest",
		"https://a.example; script-src *",
	]) {
		assert.throws(() => renderSite(base, { ...options, supabaseUrl }), /VITE_SUPABASE_URL/, supabaseUrl);
	}
	for (const embedAncestors of ["*", "pos.example", "https://pos.example/path", "http://pos.example"]) {
		assert.throws(() => renderSite(base, { ...options, embedAncestors }), /BUSINESS_EMBED_ANCESTORS/, embedAncestors);
	}
});

test("ハッシュは、実行される直書きのスクリプトだけから取る", () => {
	const html = `<script src="/a.js"></script><script type="application/ld+json">{}</script>
		<script>a()</script><script type="module" async="">b()</script>`;
	// echo -n 'a()' | openssl dgst -sha256 -binary | base64
	assert.deepEqual(inlineScriptHashes(html)[0], "'sha256-qVpDBgj7bpq5hMAcGp3AOc79J3Y1Z4HvySTwKrWDoy4='");
	assert.equal(inlineScriptHashes(html).length, 2);
});
