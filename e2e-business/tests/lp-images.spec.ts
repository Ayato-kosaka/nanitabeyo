import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { DAY, KEY, openGuestPages } from "../support/guestPages";
import { test } from "../support/test";

/*
#2194 【設計】店舗向けサイトに載せる画面の画像を、動いている «お試し» の台帳から撮る。描き起こした画面は、
アプリが変わった日から事実と違う絵になる。検査ではないので、LP_IMAGES が無いときは実行しない。

    LP_IMAGES=/tmp/lp pnpm --filter e2e-business exec playwright test tests/lp-images.spec.ts --project=pc
    python3 app-business/scripts/lp-images/build.py /tmp/lp
*/
const out = resolve(process.env.LP_IMAGES ?? "shots/lp");
test.skip(!process.env.LP_IMAGES, "店舗向けサイトの画像を作り直すときだけ実行する");
test.use({ deviceScaleFactor: 2, colorScheme: "light", reducedMotion: "reduce" } as object);

type Clip = { x: number; y: number; width: number; height: number };
const IPAD = { width: 1180, height: 820 };

async function save(page: Page, name: string, clip?: Clip) {
	mkdirSync(out, { recursive: true });
	// «お試し利用中» の帯は、紹介の画像では隠す。見本のデータであることは、サイトの本文に書いてある
	await page.evaluate(() => {
		for (const text of document.querySelectorAll<HTMLElement>("p"))
			if (text.textContent?.startsWith("お試し利用中です")) text.parentElement!.style.display = "none";
	});
	await page.addStyleTag({ content: "*{caret-color:transparent!important}" });
	await page.evaluate(() => document.fonts.ready);
	await page.waitForTimeout(600);
	await page.screenshot({ path: join(out, `${name}.png`), clip, animations: "disabled" });
}
const open = async (page: Page, path: string, size: { width: number; height: number }) => {
	await page.setViewportSize(size);
	await page.goto(`/app/demo/${path}`);
	await page.getByText("お試し利用中です").waitFor();
};
const cards = (page: Page) => page.locator("[data-card]").first().waitFor();
const boxOf = async (locator: Locator) => (await locator.boundingBox())!;

test("台帳", async ({ page }) => {
	await open(page, "ledger", IPAD);
	await cards(page);
	await save(page, "ledger");
	await open(page, "ledger", { width: 390, height: 760 });
	await cards(page);
	await save(page, "ledger-phone", { x: 0, y: 0, width: 390, height: 690 });
});

test("予約の登録", async ({ page }) => {
	const choose = async () => {
		await page.getByRole("button", { name: "6名", exact: true }).click();
		await page.getByRole("button", { name: /^19:30/ }).click();
	};
	await open(page, "reservations/new", { width: 1180, height: 1000 });
	await choose();
	await save(page, "booking", { x: 64, y: 156, width: 552, height: 544 });
	await open(page, "reservations/new", { width: 390, height: 1100 });
	await choose();
	await save(page, "booking-phone", { x: 0, y: 160, width: 390, height: 604 });
});

test("配席の確認", async ({ page }) => {
	for (const [name, width] of [
		["seating", 820],
		["seating-phone", 390],
	] as const) {
		await open(page, "seating", { width, height: 1400 });
		const title = page.getByText("変更点", { exact: true });
		await title.waitFor();
		await page.evaluate(() => scrollTo(0, 0));
		const left = width > 700 ? 64 : 0;
		const { y } = await boxOf(title);
		// 上の帯を隠した分だけ、位置が上がる
		await save(page, `${name}-measure`);
		const after = await boxOf(title);
		await save(page, name, {
			x: left,
			y: Math.min(y, after.y) - 20,
			width: width - left,
			height: width > 700 ? 438 : 520,
		});
	}
});

test("予約の内容", async ({ page }) => {
	await open(page, "ledger", IPAD);
	await cards(page);
	await page.locator("[data-card]").filter({ hasText: "清水 由美" }).first().dispatchEvent("click");
	await page.getByText("お子様用椅子").waitFor();
	await save(page, "detail", { x: 800, y: 106, width: 380, height: 372 });
});

test("オフラインでの登録", async ({ page }) => {
	await open(page, "ledger", IPAD);
	await cards(page);
	await page.getByTestId("demo-cut").click();
	await page
		.getByRole("button", { name: "予約を登録する" })
		.or(page.getByRole("link", { name: "予約を登録する" }))
		.first()
		.click();
	await page.getByRole("button", { name: /^21:00/ }).click();
	await page.getByText("仮予約で登録できます").waitFor();
	await save(page, "offline", { x: 702, y: 0, width: 478, height: 592 });
});

test("お客様の予約ページ", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 1100 });
	await openGuestPages(page, { booking: "open" });
	await page.goto(`/r/${KEY}?date=${DAY}&party=2`);
	await page.getByText("19:00").first().waitFor();
	// 試験の店名は折り返しを見るために長い。サイトでは、台帳の画像と同じ見本の店の名前にする
	await page.getByText(/^炭火焼鳥と土鍋ごはん/).evaluateAll((names) => {
		for (const name of names) name.textContent = "炉ばた 灯り";
	});
	await save(page, "guest", { x: 0, y: 0, width: 390, height: 690 });
});
