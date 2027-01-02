/**
 * #2197 Service Worker を作る（`react-router build` の後に動く）。
 *
 * 【設計】
 * - 溜めるのは «画面の殻と部品» だけ。API の答えは溜めない（端末の中の控えは app/offline の 1 か所にする）
 * - 新しい版に勝手に切り替えない（skipWaiting: false）。営業中に画面が変わると、打ちかけの予約が消える。
 *   人が «切り替える» を押したときだけ進む（app/lib/appUpdate.ts）
 * - /embed と客のページは対象にしない。よその端末に店の画面を残さない
 *
 * SW_RESCUE=1 で «何もしない» Service Worker を出す。壊れた版を配ってしまったときに
 * これを配ると、全店の端末が次に開いたときに控えの画面を捨てて元に戻る。
 */
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { generateSW } from "workbox-build";

const out = path.resolve(import.meta.dirname, "../build/client");

// 無い URL で Hosting が返す 404.html。/404 という «ある» ページとしては残さない
await cp(path.join(out, "404/index.html"), path.join(out, "404.html"));
await rm(path.join(out, "404"), { recursive: true, force: true });

if (process.env.SW_RESCUE === "1") {
	await writeFile(
		path.join(out, "sw.js"),
		`self.addEventListener("install",()=>self.skipWaiting());
self.addEventListener("activate",(event)=>event.waitUntil((async()=>{
  for(const key of await caches.keys())await caches.delete(key);
  await self.registration.unregister();
  for(const client of await self.clients.matchAll({type:"window"}))client.navigate(client.url);
})()));
`,
	);
	console.log("sw.js: rescue");
	process.exit(0);
}

const { count, size, warnings } = await generateSW({
	globDirectory: out,
	globPatterns: ["__spa-fallback.html", "assets/**/*.{js,css,woff2}", "icons/*.png", "manifest.webmanifest"],
	// PDF を読む部品は大きく（約 0.5MB）、メニューの PDF を選択した時だけ使う。その時に取得する
	globIgnores: ["assets/pdf-*.js"],
	swDest: path.join(out, "sw.js"),
	navigateFallback: "/__spa-fallback.html",
	navigateFallbackAllowlist: [/^\/app(\/|$)/],
	cleanupOutdatedCaches: true,
	clientsClaim: true,
	skipWaiting: false,
	// 1 ファイルにする。読み込み先の取得に失敗すると登録ごと外すブラウザがある
	inlineWorkboxRuntime: true,
	// 名前に中身の印が入ったファイルは、同じ名前なら同じ中身
	dontCacheBustURLsMatching: /^assets\//,
	sourcemap: false,
});
if (warnings.length > 0) {
	console.error(warnings.join("\n"));
	process.exit(1);
}
const source = await readFile(path.join(out, "sw.js"), "utf8");
if (/self\.skipWaiting\(\)\s*[,;]\s*(?!\})/.test(source.replace(/"message"[\s\S]{0,200}?skipWaiting\(\)/, ""))) {
	console.error("sw.js が勝手に切り替わる設定になっています");
	process.exit(1);
}
console.log(`sw.js: ${count} files, ${(size / 1024).toFixed(0)} KB`);
