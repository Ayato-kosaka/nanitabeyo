import path from "node:path";
import { defineConfig } from "vitest/config";

// React Router のプラグインはテストでは要らない（ルートの変換が入ると部品を単体で読めない）
export default defineConfig({
	resolve: {
		alias: { "@shared": path.resolve(import.meta.dirname, "../shared"), "~": path.resolve(import.meta.dirname, "app") },
		dedupe: ["zod", "react"],
	},
	esbuild: false,
	oxc: { jsx: { runtime: "automatic" } },
	test: {
		environment: "jsdom",
		include: ["app/**/*.test.{ts,tsx}", "scripts/**/*.test.mjs"],
		setupFiles: ["./vitest.setup.ts"],
		// 台帳の時刻は店の時間で出す。手元の時計の地域に寄りかかったテストを通さない
		env: { TZ: "America/New_York" },
	},
});
