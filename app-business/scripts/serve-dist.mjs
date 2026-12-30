/**
 * #2197 配信（Firebase Hosting）と同じ規則で build/client を手元に出す。
 *
 *   node scripts/serve-dist.mjs [--port 5281] [--api http://localhost:3000]
 *
 * 【設計】`vite preview` は無い URL に index.html（= LP）を返すので、«台帳の URL を直接開く» と
 * «無い URL は 404» の 2 つを確かめられない。規則は firebase.json の app-business のサイトと同じものを
 * REWRITES に書いてある。片方だけ直さないこと（scripts/test-business-hosting-config.mjs が突き合わせる）。
 */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { pipeline } from "node:stream";
import { createGzip } from "node:zlib";

/** 殻（__spa-fallback.html）で開く道。上から順に当てる */
export const SPA_REWRITES = [
	"/app",
	"/app/**",
	"/auth/callback",
	"/invite/**",
	"/account/**",
	"/embed/**",
	"/r/**",
	"/m/**",
	"/pay/**",
	"/ops",
	"/ops/**",
	"/dev/**",
];

const root = path.resolve(import.meta.dirname, "../build/client");
const arg = (name, fallback) => {
	const index = process.argv.indexOf(`--${name}`);
	return index > 0 ? process.argv[index + 1] : fallback;
};
const port = Number(arg("port", process.env.PORT ?? 5281));
const api = arg("api", process.env.API_ORIGIN ?? null);

const TYPES = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json",
	".webmanifest": "application/manifest+json",
	".png": "image/png",
	".jpg": "image/jpeg",
	".webp": "image/webp",
	".svg": "image/svg+xml",
	".ico": "image/x-icon",
	".txt": "text/plain; charset=utf-8",
	".woff2": "font/woff2",
};

export const matches = (pattern, pathname) =>
	pattern.endsWith("/**") ? pathname.startsWith(pattern.slice(0, -2)) : pathname === pattern;

const isFile = async (file) => {
	try {
		return (await stat(file)).isFile();
	} catch {
		return false;
	}
};

async function resolveFile(pathname) {
	const safe = path.normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "");
	const base = path.join(root, safe);
	if (!base.startsWith(root)) return null;
	// cleanUrls: 拡張子なしの道は .html か index.html を探す
	for (const file of [base, `${base}.html`, path.join(base, "index.html")]) {
		if (await isFile(file)) return file;
	}
	return null;
}

function cacheControl(pathname) {
	if (pathname.startsWith("/assets/")) return "public, max-age=31536000, immutable";
	return "no-cache";
}

function send(request, response, file, status, pathname) {
	const headers = {
		"content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
		"cache-control": cacheControl(pathname),
		"x-content-type-options": "nosniff",
		"referrer-policy": "strict-origin-when-cross-origin",
	};
	const isText = /text|javascript|json|svg/.test(headers["content-type"]);
	const isGzip = isText && /\bgzip\b/.test(String(request.headers["accept-encoding"] ?? ""));
	if (isGzip) headers["content-encoding"] = "gzip";
	response.writeHead(status, headers);
	if (request.method === "HEAD") return response.end();
	const done = () => response.destroy();
	if (isGzip) pipeline(createReadStream(file), createGzip(), response, done);
	else pipeline(createReadStream(file), response, done);
}

function proxy(request, response) {
	if (!api) {
		response.writeHead(503, { "content-type": "application/json" });
		response.end(JSON.stringify({ code: "NO_API", message: "--api を付けていません" }));
		return;
	}
	const target = new URL(request.url, api);
	const upstream = http.request(
		target,
		{ method: request.method, headers: { ...request.headers, host: target.host } },
		(reply) => {
			response.writeHead(reply.statusCode ?? 502, reply.headers);
			reply.pipe(response);
		},
	);
	upstream.on("error", () => {
		response.writeHead(502, { "content-type": "application/json" });
		response.end(JSON.stringify({ code: "BAD_GATEWAY", message: "API に届きません" }));
	});
	request.pipe(upstream);
}

if (import.meta.filename === process.argv[1]) {
	http
		.createServer(async (request, response) => {
			const { pathname } = new URL(request.url ?? "/", "http://localhost");
			if (pathname.startsWith("/v1/")) return proxy(request, response);
			if (pathname !== "/" && pathname.endsWith("/")) {
				response.writeHead(301, { location: pathname.replace(/\/+$/, "") });
				return response.end();
			}
			const file = await resolveFile(pathname);
			if (file) return send(request, response, file, 200, pathname);
			if (SPA_REWRITES.some((pattern) => matches(pattern, pathname))) {
				return send(request, response, path.join(root, "__spa-fallback.html"), 200, pathname);
			}
			return send(request, response, path.join(root, "404.html"), 404, pathname);
		})
		.listen(port, () => console.log(`http://localhost:${port}`));
}
