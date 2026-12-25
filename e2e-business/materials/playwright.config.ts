import { join, resolve } from "node:path";
import { defineConfig, type PlaywrightTestConfig } from "@playwright/test";
import base from "../playwright.config";
import { OUT } from "./out-dir";

/** 資料の撮影。配信・ブラウザー・時刻の設定は試験と共通とし、出力先と画面の大きさだけを変更する。起動は run.mjs から行う */
const server = base.webServer as Exclude<PlaywrightTestConfig["webServer"], unknown[] | undefined>;

export default defineConfig({
	...base,
	testDir: ".",
	outputDir: join(OUT, "failed"),
	globalSetup: "./plan.ts",
	retries: 0,
	timeout: 300_000,
	reporter: [["dot"], ["json", { outputFile: join(OUT, "result.json") }]],
	// 既に配信されているものを使用すると、別の版を撮影するおそれがある
	webServer: server && { ...server, cwd: resolve(__dirname, ".."), reuseExistingServer: false },
	use: {
		...base.use,
		trace: "off",
		contextOptions: { reducedMotion: "reduce" },
		colorScheme: "light",
		// 日付の入力欄は、ブラウザーの言語で表示される
		launchOptions: { ...base.use?.launchOptions, env: { ...process.env, LANGUAGE: "ja" } as Record<string, string> },
		// 部品が表示されない場合に、該当の部品を示して短い時間で失敗とする
		actionTimeout: 20_000,
	},
	projects: [
		{
			name: "pc",
			testMatch: "stills.shoot.ts",
			use: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.25 },
		},
		{
			name: "phone",
			testMatch: "stills.shoot.ts",
			use: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true },
		},
		{ name: "video", testMatch: "videos.shoot.ts" },
	],
});
