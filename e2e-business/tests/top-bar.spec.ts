import type { Page } from "@playwright/test";
import { addDays } from "@shared/domain/serviceDate";
import { openStore } from "../support/store";
import { expect, NETWORK_NOISE, test, TODAY } from "../support/test";

/** 画面の上部に並ぶもの（文字と操作）のうち、重なっている組と、画面の外へ出たもの */
const clashesIn = (page: Page) =>
	page
		.locator("header")
		.first()
		.evaluate((bar) => {
			const isShown = (node: Element) => {
				const { width, height } = node.getBoundingClientRect();
				const style = getComputedStyle(node);
				return width > 1 && height > 1 && style.visibility !== "hidden" && style.clip === "auto";
			};
			const isHidden = (node: Element) => {
				for (let one: Element | null = node; one && one !== bar; one = one.parentElement) {
					if (one.classList.contains("sr-only") || !isShown(one)) return true;
				}
				return false;
			};
			const boxes: { text: string; node: Element; box: DOMRect }[] = [];
			const walker = document.createTreeWalker(bar, NodeFilter.SHOW_TEXT);
			while (walker.nextNode()) {
				const text = walker.currentNode.textContent!.trim();
				const node = walker.currentNode.parentElement!;
				if (!text || isHidden(node)) continue;
				const range = document.createRange();
				range.selectNodeContents(walker.currentNode);
				const box = range.getBoundingClientRect();
				// 省略（…）で隠れた分は、見えている枠までとする
				const frame = node.getBoundingClientRect();
				const right = Math.min(box.right, getComputedStyle(node).overflow === "hidden" ? frame.right : box.right);
				boxes.push({ text, node, box: new DOMRect(box.x, box.y, right - box.x, box.height) });
			}
			for (const node of bar.querySelectorAll("button, a")) {
				if (!isHidden(node))
					boxes.push({
						text: node.getAttribute("aria-label") ?? node.textContent!,
						node,
						box: node.getBoundingClientRect(),
					});
			}
			const found: string[] = [];
			const frame = bar.getBoundingClientRect();
			for (const [index, a] of boxes.entries()) {
				if (a.box.right > innerWidth + 0.5) found.push(`画面の外: ${a.text}`);
				if (a.box.top < frame.top - 0.5 || a.box.bottom > frame.bottom + 0.5) found.push(`帯の外: ${a.text}`);
				for (const b of boxes.slice(index + 1)) {
					if (a.node.contains(b.node) || b.node.contains(a.node)) continue;
					const x = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
					const y = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
					if (x > 1 && y > 1) found.push(`${a.text} と ${b.text}（${Math.round(x)}px）`);
				}
			}
			return found;
		});

/** 店舗名に残る幅。0 に近いと、どの店舗の画面かが分からない */
const nameWidth = (page: Page) =>
	page
		.locator("header .truncate")
		.first()
		.evaluate((node) => node.getBoundingClientRect().width);

/** 768・850 = iPad の縦と、画面を分割した iPad。1024・1280 = 表記が切り替わる境目 */
const WIDTHS = [768, 850, 1023, 1024, 1279, 1280];
const SCREENS = ["/ledger", "/ledger/floor", "/ledger/calendar", "/guests"];

/** 各幅で、重なりとはみ出しを集める */
async function inspect(page: Page, at: string, shot: string, widths: readonly number[] = WIDTHS): Promise<string[]> {
	const found: string[] = [];
	for (const width of widths) {
		await page.setViewportSize({ width, height: 900 });
		await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
		for (const clash of await clashesIn(page)) found.push(`${at} ${width}px: ${clash}`);
		const name = await nameWidth(page);
		if (name < 48) found.push(`${at} ${width}px: 店舗名の幅が ${Math.round(name)}px`);
		if (process.env.SHOTS && width <= 1024)
			await page.screenshot({
				path: `shots/top-bar/${shot}${at.replace(/[/?=]/g, "-")}-${width}.png`,
				clip: { x: 0, y: 0, width, height: 130 },
			});
	}
	return found;
}

// #2367 日付の枠が中身より狭くなり、組数・人数が、隣の「ネット予約」の表示に重なっていた
for (const isPaused of [false, true]) {
	const reception = isPaused ? "受付の停止中" : "受付中";
	test(`画面の上部は、接続中も通信の切断中も、どの幅でも重ならない（${reception}）`, async ({ page, context, guard }, {
		project,
	}) => {
		test.skip(project.name !== "pc", "幅を変えて確かめるので、1 つの設定だけで行う");
		test.slow();
		guard.allow(NETWORK_NOISE);
		const store = await openStore(page);
		if (isPaused) store.apply({ type: "reception.pause", untilMs: store.nowMs() + 30 * 60_000 });
		const found: string[] = [];
		const look = async (screen: string, isCut: boolean) =>
			found.push(...(await inspect(page, `${screen}${isCut ? "・切断中" : ""}`, isPaused ? "paused" : "open")));
		for (const screen of SCREENS) {
			store.isCut = false;
			await page.goto(`${store.root}${screen}`);
			await expect(
				page.getByText(isPaused ? "受付停止中" : "ネット予約 受付中", { exact: !isPaused }).first(),
			).toBeAttached();
			if (screen !== "/guests") await expect(page.getByTestId("day-summary")).toContainText("名");
			await look(screen, false);
			store.isCut = true;
			await context.setOffline(true);
			await expect(page.getByTestId("strip-offline")).toBeVisible({ timeout: 15_000 });
			await look(screen, true);
			await context.setOffline(false);
		}
		expect(found).toEqual([]);
	});
}

// 担当者のボタンが並ぶ共用の端末・英語・本日以外の日付（「今日」のボタンが並ぶ）では、並ぶものが増えるか長くなる
for (const { name, isSharedDevice, locale } of [
	{ name: "共用の端末", isSharedDevice: true, locale: "ja" },
	{ name: "共用の端末・英語", isSharedDevice: true, locale: "en" },
	{ name: "英語", isSharedDevice: false, locale: "en" },
	{ name: "日本語", isSharedDevice: false, locale: "ja" },
]) {
	test(`画面の上部は、本日も、ほかの日も、重ならず、画面の外へ出ない（${name}）`, async ({ page, guard }, {
		project,
	}) => {
		test.skip(project.name !== "pc", "幅を変えて確かめるので、1 つの設定だけで行う");
		test.slow();
		guard.allow(NETWORK_NOISE);
		await page.addInitScript((value) => localStorage.setItem("nb-business-locale", value), locale);
		const store = await openStore(page, { isSharedDevice });
		const found: string[] = [];
		for (const isPaused of [false, true]) {
			if (isPaused) store.apply({ type: "reception.pause", untilMs: store.nowMs() + 30 * 60_000 });
			for (const screen of ["/ledger", `/ledger?date=${addDays(TODAY, 1)}`, "/guests"]) {
				await page.goto(`${store.root}${screen}`);
				if (screen !== "/guests") await expect(page.getByTestId("day-summary")).toContainText(/\d/);
				const shot = `${isSharedDevice ? "shared" : "own"}-${locale}-${isPaused ? "paused" : "open"}`;
				found.push(...(await inspect(page, `${isPaused ? "停止中 " : ""}${screen}`, shot)));
			}
		}
		expect(found).toEqual([]);
	});
}
