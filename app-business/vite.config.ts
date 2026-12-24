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
	build: { sourcemap: "hidden" },
});
