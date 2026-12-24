import { existsSync } from "node:fs";
import { defineConfig, devices, type PlaywrightTestConfig } from "@playwright/test";

/**
 * #2197 店向けの画面の通し。サーバー無しで動く «お試しの店» と、口を差し替えた «本物の店» の 2 つで見る。
 *
 *   pnpm --filter app-business build && pnpm --filter e2e-business test
 *   pnpm --filter e2e-business shots            画面を撮る（shots/ に出る）
 *   PLAYWRIGHT_BASE_URL=https://... を付けると、配ってあるものへ当てる
 *
 * 【設計】3 つの大きさは «端末の種類» ではなく «使い方» の違いで選んでいる。
 * ipad = 店の台帳（指・横置き）、phone = 店の外で見る人（指・390px）、pc = 事務所（マウス）。
 */
const PORT = Number(process.env.PLAYWRIGHT_PORT ?? 5290);
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${PORT}`;
const localServer: PlaywrightTestConfig["webServer"] = {
	command: `node ../app-business/scripts/serve-dist.mjs --port ${PORT}`,
	url: `${baseURL}/ping.txt`,
	reuseExistingServer: !process.env.CI,
	timeout: 15_000,
};

/** 版の合うブラウザが無い開発機（通信できず install もできない）だけ、置いてあるものを使う */
const INSTALLED = "/opt/pw-browsers/chromium";
const launchOptions = !process.env.CI && existsSync(INSTALLED) ? { executablePath: INSTALLED } : {};

export default defineConfig({
	testDir: "./tests",
	fullyParallel: true,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 1 : 0,
	workers: process.env.CI ? 2 : 1,
	timeout: 60_000,
	expect: { timeout: 10_000 },
	reporter: [["list"], ["html", { open: "never" }]],
	webServer: process.env.PLAYWRIGHT_BASE_URL ? undefined : localServer,
	use: {
		baseURL,
		locale: "ja-JP",
		timezoneId: "Asia/Tokyo",
		// 切れたまま開き直す試験だけが、自分で allow にする。ほかでは前の版の控えを挟ませない
		serviceWorkers: "block",
		trace: "retain-on-failure",
		screenshot: "only-on-failure",
		launchOptions,
	},
	projects: [
		{ name: "ipad", use: { viewport: { width: 1180, height: 820 }, hasTouch: true, deviceScaleFactor: 2 } },
		{ name: "phone", use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 } },
		{ name: "pc", use: { viewport: { width: 1440, height: 900 } } },
	],
});
