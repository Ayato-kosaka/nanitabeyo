import { mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Page } from "@playwright/test";
import { IMAGE_SOURCES, IMAGES } from "../../app-business/app/features/lp/site/images";
import { DAY, KEY, openGuestPages } from "../support/guestPages";
import { expect, test } from "../support/test";

const FOLDER = resolve(__dirname, "../../app-business/public/lp");
type Listed = { file: string; width: number; height: number; source: keyof typeof IMAGE_SOURCES; alt?: string };
const LISTED: readonly Listed[] = Object.values(IMAGES);

test("店舗向けサイトの画像は、すべて一覧にあり、出所・使用の条件・大きさが正しい", async ({ page }, info) => {
	test.skip(info.project.name !== "pc", "ファイルの確認のため、1 回だけ実行する");
	const files = readdirSync(FOLDER).filter((file) => !file.endsWith(".woff2"));
	expect(files.sort()).toEqual(LISTED.map((image) => image.file).sort());
	await page.goto("/ping.txt");
	for (const { file, width, height, source, alt } of LISTED) {
		const { title, license } = IMAGE_SOURCES[source];
		expect(title && license, file).toBeTruthy();
		// 人の線画とロゴは飾りとして扱い、画面の画像には内容の説明を付ける
		if (source === "screen" || source === "app") expect(alt, file).toBeTruthy();
		const size = await page.evaluate(async (src) => {
			const image = new Image();
			image.src = src;
			await image.decode();
			return [image.naturalWidth, image.naturalHeight];
		}, `/lp/${file}`);
		// 線画（SVG）の大きさは、縦横比で決まる
		expect(size[0]! / size[1]!, file).toBeCloseTo(width / height, 2);
		if (!file.endsWith(".svg")) expect(size, file).toEqual([width, height]);
	}
});

/*
#2194 【設計】店舗向けサイトに載せる画面の画像を、動作する見本の台帳から撮る。描き起こした画面は、
アプリが変わった日から事実と違う絵になる。検査ではないので、LP_IMAGES が無いときは実行しない。
撮影した画像は、必要な範囲を切り出し、幅を images.ts の値に縮めて WebP にし、public/lp/ に置く。

    LP_IMAGES=/tmp/lp pnpm --filter e2e-business exec playwright test tests/lp-images.spec.ts --project=pc
*/
const out = resolve(process.env.LP_IMAGES ?? "shots/lp");

test.describe("画像の撮影", () => {
	test.skip(!process.env.LP_IMAGES, "店舗向けサイトの画像を撮影するときだけ実行する");
	test.use({ deviceScaleFactor: 2, colorScheme: "light", reducedMotion: "reduce" } as object);

	const save = async (page: Page, name: string) => {
		mkdirSync(out, { recursive: true });
		// 「お試し利用中」の帯は、紹介の画像では隠す。見本のデータであることは、サイトの本文に書いてある
		await page.evaluate(() => {
			for (const text of document.querySelectorAll<HTMLElement>("p"))
				if (text.textContent?.startsWith("お試し利用中です")) text.parentElement!.style.display = "none";
		});
		await page.addStyleTag({ content: "*{caret-color:transparent!important}" });
		await page.evaluate(() => document.fonts.ready);
		await page.waitForTimeout(600);
		await page.screenshot({ path: join(out, `${name}.png`), animations: "disabled" });
	};
	const open = async (page: Page, path: string) => {
		await page.setViewportSize({ width: 1180, height: 820 });
		await page.goto(`/app/demo/${path}`);
		await page.getByText("お試し利用中です").waitFor();
	};

	test("台帳と、通信が切れている間の台帳", async ({ page }) => {
		await open(page, "ledger");
		await page.locator("[data-card]").first().waitFor();
		await save(page, "screen-ledger");
		await page.getByTestId("demo-cut").click();
		await save(page, "screen-offline");
	});

	test("予約の登録", async ({ page }) => {
		await open(page, "reservations/new");
		await page.getByRole("button", { name: "4名", exact: true }).click();
		await page.getByRole("button", { name: /^19:00/ }).click();
		await save(page, "screen-booking");
	});

	test("お客様の予約ページ", async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 690 });
		await openGuestPages(page, { booking: "open" });
		await page.goto(`/r/${KEY}?date=${DAY}&party=2`);
		await page.getByText("19:00").first().waitFor();
		// 試験の店名は折り返しを見るために長い。サイトでは、台帳の画像と同じ見本の店の名前にする
		await page.getByText(/^炭火焼鳥と土鍋ごはん/).evaluateAll((names) => {
			for (const name of names) name.textContent = "炉ばた 灯り";
		});
		await save(page, "screen-guest");
	});
});
