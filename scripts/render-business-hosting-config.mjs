// #2197 店向けの web（app-business）を配信する設定を、firebase.json の定義から作る。
//
//   node scripts/render-business-hosting-config.mjs --target development|production [--dist app-business/build/client]
//
//   入力（環境変数）
//     VITE_SUPABASE_URL        ビルドに使ったものと同じ値。通信の許可（CSP）に入れる
//     BUSINESS_EMBED_ANCESTORS 埋め込みを許す親ページのオリジン（空白区切り）。無ければどこにも埋め込めない
//     BUSINESS_HOSTING_SITE    本番のサイト名（target=production のときだけ要る）
//   出力: <dist>/../firebase.json（`firebase deploy --config` に渡す）。dist からソースマップを消す
//
// 【設計】
// - 規則（ヘッダ・戻し先）の正は firebase.json の `nanitabeyo-business-dev` 1 件だけ。本番用をもう 1 件
//   書くと片方だけ直る。本番との差は «サイト名・API の向き先・検索に載せるか・開発用の道» の 4 つで、ここで差し替える
// - 事前に作った HTML には、画面を起こすための小さなスクリプトが直接書いてある。`'unsafe-inline'` で
//   許すと CSP を付ける意味が無くなるので、**いま配る HTML の中身から** ハッシュを計算して入れる。
//   だから firebase.json をそのまま deploy すると画面が動かない（印が残るので気づける）
// - 埋め込みを許す相手は本来 «接続ごと» に変える。静的なヘッダでは書けないので、ここでは全接続ぶんの合計を許す

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const DEV_SITE = "nanitabeyo-business-dev";
/** API（Cloud Run）の URL に入る番号。API の設定値 CLOUD_RUN_URL と同じ宛先にする */
const API_PROJECT_NUMBER = "386582543095";

/** HTML に直接書かれた «実行される» スクリプトの CSP 用ハッシュ（JSON-LD などのデータは対象外） */
export function inlineScriptHashes(html) {
	const hashes = [];
	for (const [, attributes, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
		const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attributes)?.[1] ?? "text/javascript";
		if (/\bsrc\s*=/i.test(attributes) || !/^(module|text\/javascript|application\/javascript)$/i.test(type)) continue;
		hashes.push(`'sha256-${createHash("sha256").update(body).digest("base64")}'`);
	}
	return hashes;
}

function origin(value, name, protocols) {
	let url;
	try {
		url = new URL(value);
	} catch {
		throw new Error(`${name} が URL ではありません: ${value}`);
	}
	if (!protocols.includes(url.protocol) || url.origin !== value.replace(/\/$/, "")) {
		throw new Error(`${name} は «https://ホスト名» の形で書いてください: ${value}`);
	}
	return url.origin;
}

/**
 * @param {object} base firebase.json の開発用サイトの定義
 * @param {{ target: string, site?: string, supabaseUrl: string, embedAncestors?: string, hashes: string[] }} options
 */
export function renderSite(base, { target, site, supabaseUrl, embedAncestors = "", hashes }) {
	const supabase = origin(supabaseUrl, "VITE_SUPABASE_URL", ["https:"]);
	const ancestors = embedAncestors
		.split(/\s+/)
		.filter(Boolean)
		.map((value) => origin(value, "BUSINESS_EMBED_ANCESTORS", ["https:"]));
	const out = structuredClone(base);
	if (target === "production") {
		if (!site) throw new Error("変数 BUSINESS_HOSTING_SITE（本番のサイト名）がありません");
		if (site === DEV_SITE) throw new Error("本番のサイト名が開発用と同じです");
		out.site = site;
		out.rewrites = out.rewrites.filter((rule) => rule.source !== "/dev/**");
		for (const rule of out.rewrites) if (rule.run) rule.run.serviceId = "api-production";
		// 検索に載せるのは紹介のページと、客が開く予約ページだけ。ログインの内側と合言葉つきの URL は載せない
		for (const rule of out.headers) rule.headers = rule.headers.filter((header) => header.key !== "X-Robots-Tag");
		for (const { source, destination } of out.rewrites) {
			if (destination && source !== "/r/**") {
				out.headers.push({ source, headers: [{ key: "X-Robots-Tag", value: "noindex" }] });
			}
		}
	}

	// 通話の音声（WebSocket）は Hosting が中継できないため、画面から API へ直接つなぐ（api の live-config.ts の lineOrigin）
	const api = out.rewrites.find((rule) => rule.run).run;
	const fill = (value) =>
		value
			.replace("__INLINE_SCRIPT_HASHES__", [...new Set(hashes)].sort().join(" "))
			.replace("__SUPABASE_ORIGINS__", `${supabase} ${supabase.replace("https:", "wss:")}`)
			.replace("__VOICE_LINE_ORIGIN__", `wss://${api.serviceId}-${API_PROJECT_NUMBER}.${api.region}.run.app`)
			.replace("__EMBED_ANCESTORS__", ancestors.join(" ") || "'none'");
	for (const rule of out.headers) for (const header of rule.headers) header.value = fill(header.value);

	const left = /__[A-Z_]+__/.exec(JSON.stringify(out.headers));
	if (left) throw new Error(`埋めていない印が残っています: ${left[0]}`);
	return out;
}

function filesUnder(dir) {
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => join(entry.parentPath, entry.name));
}

function main(argv) {
	const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
	const target = option("--target");
	if (target !== "development" && target !== "production") {
		throw new Error("--target は development か production です");
	}
	const dist = resolve(ROOT, option("--dist") ?? "app-business/build/client");
	for (const name of ["index.html", "404.html", "__spa-fallback.html", "sw.js"]) {
		if (!existsSync(join(dist, name)))
			throw new Error(`${relative(ROOT, dist)}/${name} がありません。先にビルドしてください`);
	}

	const files = filesUnder(dist);
	const maps = files.filter((file) => file.endsWith(".map"));
	for (const file of maps) rmSync(file);
	const pointing = files.filter(
		(file) => /\.(js|css)$/.test(file) && /[#@] sourceMappingURL=(?!data:)/.test(readFileSync(file, "utf8")),
	);
	if (pointing.length > 0) throw new Error(`ソースマップを指す行が残っています: ${relative(dist, pointing[0])}`);

	const base = JSON.parse(readFileSync(join(ROOT, "firebase.json"), "utf8")).hosting.find((h) => h.site === DEV_SITE);
	const rendered = renderSite(base, {
		target,
		site: process.env.BUSINESS_HOSTING_SITE,
		supabaseUrl: process.env.VITE_SUPABASE_URL ?? "",
		embedAncestors: process.env.BUSINESS_EMBED_ANCESTORS,
		hashes: files
			.filter((file) => file.endsWith(".html"))
			.flatMap((file) => inlineScriptHashes(readFileSync(file, "utf8"))),
	});
	const out = join(dirname(dist), "firebase.json");
	rendered.public = relative(dirname(out), dist);
	writeFileSync(out, `${JSON.stringify({ hosting: [rendered] }, null, "\t")}\n`);
	console.log(`✅ ${relative(ROOT, out)}: サイト ${rendered.site} / ソースマップ ${maps.length} 個を削除`);
}

// テストから import されたときは実行しない
if (process.argv[1] === fileURLToPath(import.meta.url)) {
	try {
		main(process.argv.slice(2));
	} catch (error) {
		console.error(`::error::${error.message}`);
		process.exitCode = 1;
	}
}
