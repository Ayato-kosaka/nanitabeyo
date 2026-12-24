import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { devices, type Page } from "@playwright/test";
import { expectAccessible, expectTidy } from "../support/checks";
import { expect, test } from "../support/test";

/** 一般向けサイト（lp-consumer）。アプリ本体・店舗向けサイトとは別に配信する静的な 1 ページ */
type Site = {
	build: (out: string, overrides?: object) => string;
	serve: (port: number, root: string) => Server;
};
const SOURCE = resolve(__dirname, "../../lp-consumer");

async function open(page: Page, guard: { allow: (pattern: RegExp) => void }, overrides: object = {}) {
	const site = (await import(pathToFileURL(join(SOURCE, "build.mjs")).href)) as Site;
	const out = mkdtempSync(join(tmpdir(), "lp-consumer-"));
	site.build(out, overrides);
	const server = site.serve(0, out);
	await new Promise((done) => server.once("listening", done));
	const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	// 試験の間だけ動かすサーバー。ほかの宛先への通信は、これまでどおり失敗にする
	guard.allow(new RegExp(`^よそへの通信: ${origin}$`));
	await page.goto(`${origin}/`);
	return () => {
		server.close();
		rmSync(out, { recursive: true });
	};
}
const stores = (page: Page) => page.getByRole("link", { name: /App Store|Google Play/ });

test("一般向けサイト: 画像がすべて表示され、崩れが無く、アプリの入手先と規約を開ける @smoke", async ({
	page,
	guard,
}, info) => {
	const close = await open(page, guard);
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("比べる前に、今日の店が決まる。");
	for (const image of await page.locator("img:visible").all()) await image.scrollIntoViewIfNeeded();
	const broken = () =>
		page.evaluate(() =>
			[...document.images]
				.filter((image) => image.checkVisibility() && !(image.complete && image.naturalWidth > 0))
				.map((image) => image.src),
		);
	await expect.poll(broken).toEqual([]);
	if (process.env.SHOTS) {
		await page.evaluate(() => scrollTo(0, 0));
		await page.screenshot({
			path: `shots/lp-consumer/${info.project.name}.png`,
			animations: "disabled",
			fullPage: true,
		});
	}
	await expectTidy(page);
	await expectAccessible(page);
	const links = await page.locator("a[href]").evaluateAll((all) => all.map((link) => link.getAttribute("href")!));
	for (const id of links.filter((href) => href.startsWith("#"))) await expect(page.locator(id)).toHaveCount(1);
	// 開けない先・仮の URL を載せない
	const allowed = /^(\/|#[a-z]+|https:\/\/(app\.nanitabeyo\.net|apps\.apple\.com|play\.google\.com)\/.+)$/;
	expect(links.filter((href) => !allowed.test(href))).toEqual([]);
	// 根拠を示せない数字と表現を載せない
	expect(await page.locator("body").innerText()).not.toMatch(/\d[\d,]*(万|件|店舗)|No\.1|業界初|満足度|★/);
	// アプリが対応するすべての言語の入口がある
	const locales = page.getByRole("listitem").filter({ has: page.locator("a[hreflang]") });
	await expect(locales).toHaveCount(8);
	close();
});

test("一般向けサイト: 端末に合うストアだけを表示し、判別できない端末では両方を表示する", async ({ browser, guard }) => {
	for (const [device, names] of [
		["iPhone 14", ["App Store からダウンロード"]],
		["Pixel 7", ["Google Play で手に入れよう"]],
		["Desktop Chrome", ["App Store からダウンロード", "Google Play で手に入れよう"]],
	] as const) {
		const { defaultBrowserType: _, ...use } = devices[device]!;
		const context = await browser.newContext(use);
		const page = await context.newPage();
		const close = await open(page, guard);
		// 最初の画面と最後の案内の 2 か所
		await expect(stores(page).filter({ visible: true })).toHaveCount(names.length * 2);
		for (const name of names) await expect(page.getByRole("link", { name }).first()).toBeVisible();
		close();
		await context.close();
	}
});

test("一般向けサイト: 設定で、ブラウザ版を先に案内し、店舗向けサイトへの入口を表示できる", async ({ page, guard }) => {
	const close = await open(page, guard, {
		primaryCta: "web",
		businessUrl: "https://business.example/",
		siteUrl: "https://www.example",
	});
	const [web, store] = await Promise.all([
		page.getByRole("link", { name: "アプリを入れずにブラウザで探す" }).first().boundingBox(),
		stores(page).filter({ visible: true }).first().boundingBox(),
	]);
	expect(web!.y).toBeLessThan(store!.y);
	await expect(page.getByRole("heading", { name: "飲食店の方へ" })).toBeVisible();
	await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://www.example/");
	await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
	await expectTidy(page);
	close();
});
