import path from "node:path";
import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const shared = path.resolve(import.meta.dirname, "../shared");

export default defineConfig({
	plugins: [tailwindcss(), reactRouter()],
	resolve: {
		// shared はビルドせずソースを直接読む（app-expo と同じ流儀）
		alias: { "@shared": shared, "~": path.resolve(import.meta.dirname, "app") },
		// shared/contracts と画面が別の zod を読むと、型は合うのに instanceof で落ちる
		dedupe: ["zod", "react", "react-dom"],
	},
	server: { port: 5280, fs: { allow: [shared, "."] } },
	build: {
		sourcemap: "hidden",
		// 小さいファイルは既定で data: として埋め込まれる。配信の決まり（CSP）は data: のスクリプトとフォントを許可しないため、
		// 埋め込まれると本番でのみ読み込みに失敗する（通話のマイクの処理で発生した）
		assetsInlineLimit: (file) => (/\.([cm]?js|woff2?)$/.test(file) ? false : undefined),
	},
});
