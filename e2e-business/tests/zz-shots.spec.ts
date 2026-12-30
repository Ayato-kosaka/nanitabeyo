import type { Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { openDishes, mediaOf, type FakeDishes } from "../support/dishes";
import { VIDEO_2S, workbookFile } from "../support/dishFiles";
import { openStore } from "../support/store";
import { expect, NETWORK_NOISE, test } from "../support/test";
import type { MenuItem } from "@shared/domain/menu";

const R = "/tmp/claude-0/s/788517038442/scratchpad/";
const OUT = `${R}fb/dish-ui/shots/`;
const IMG = `${R}fb/m24/dish/b/img/`;
const PICS: Record<string, string> = {
	刺身: "c-sashimi",
	牡蠣: "c-nabe",
	北海道: "c-nabe",
	唐揚げ: "c-karaage",
	だし巻き: "c-dashimaki",
	焼き鳥: "c-yakitori5",
	つくね: "c-tsukune",
	ご飯: "c-onigiri",
	ポテト: "g-potato",
	豆腐: "c-motsu",
	焼き魚: "b-zensai",
};
const picOf = (name: string) =>
	`/dish-img/${Object.entries(PICS).find(([key]) => name.includes(key))?.[1] ?? "b-zensai"}.webp`;
const paint = (item: MenuItem): MenuItem => ({
	...item,
	media: item.media.map((m, i) => ({
		...m,
		thumbnailUrl: i === 0 ? picOf(item.name) : "/dish-img/g-karaage.webp",
		imageUrl: i === 0 ? picOf(item.name) : "/dish-img/g-karaage.webp",
	})),
});
const WIDTHS = [
	{ w: 1440, h: 900 },
	{ w: 1024, h: 768 },
	{ w: 390, h: 844 },
];
const only = process.env.ONLY?.split(",");

async function shop(page: Page, count: number, options: Parameters<typeof openStore>[1] = {}) {
	const store = await openStore(page, options);
	const dishes = await openDishes(page, count);
	dishes.catalog = { ...dishes.catalog, items: dishes.catalog.items.map(paint) };
	await page.route("**/dish-img/**", (route) => {
		const f = IMG + route.request().url().split("/").at(-1)!;
		return existsSync(f) ? route.fulfill({ path: f, contentType: "image/webp" }) : route.abort();
	});
	await page.route("**/media/menu-photos**", (route) =>
		route.fulfill({
			json: {
				success: true,
				data: {
					uploadPath: `p${Math.random()}`,
					previewUrl: "/dish-img/c-karaage.webp",
					width: 1080,
					height: 1920,
					warnings: [],
				},
			},
		}),
	);
	return { dishes, go: (path: string) => page.goto(store.root + path) };
}
type Ctx = {
	page: Page;
	go: (path: string) => Promise<unknown>;
	dishes: FakeDishes;
	width: number;
	shot: (suffix?: string, full?: boolean) => Promise<void>;
};
const file = { name: "karaage.webp", mimeType: "image/webp", buffer: readFileSync(IMG + "c-karaage.webp") };
const nm = (page: Page) => page.getByRole("textbox", { name: /^料理名(?!・)/ });
const fillNew = async (page: Page) => {
	await page.locator("input[type=file]").first().setInputFiles([file]);
	await nm(page).fill("鶏の唐揚げ");
	await page.getByRole("button", { name: "「唐揚げ」に決定する" }).click();
	await page.getByLabel("価格", { exact: true }).fill("680");
};
const paste = async (page: Page, text: string) => {
	await page.getByLabel("貼り付ける内容").fill(text);
	await page.getByRole("button", { name: "内容を読み取る" }).click();
};
const SCENES: Record<
	string,
	{ count: number; options?: Parameters<typeof openStore>[1]; run: (ctx: Ctx) => Promise<void> }
> = {
	"list-empty": {
		count: 0,
		run: async ({ page, go, shot }) => {
			await go("/menus");
			await page.getByText("登録している料理はありません").waitFor();
			await shot();
		},
	},
	"list-1": {
		count: 1,
		run: async ({ page, go, shot }) => {
			await go("/menus");
			await page.getByText("刺身の盛り合わせ").first().waitFor();
			await shot();
		},
	},
	"list-300": {
		count: 300,
		run: async ({ page, go, shot }) => {
			await go("/menus");
			await page.getByText("刺身の盛り合わせ").first().waitFor();
			await shot();
			await page.locator("#main").evaluate((e) => e.scrollTo(0, 900));
			await page.waitForTimeout(300);
			await shot("scrolled");
		},
	},
	"list-select": {
		count: 40,
		run: async ({ page, go, shot }) => {
			await go("/menus?filter=lunch");
			await page
				.getByRole("button", { name: /を編集する$/ })
				.first()
				.waitFor();
			const st = page.getByRole("button", { name: "選択する", exact: true });
			if (await st.isVisible()) await st.click();
			await page
				.getByRole("checkbox", { name: /^表示中の/ })
				.filter({ visible: true })
				.click({ force: true });
			await page.waitForTimeout(300);
			await shot();
			await page.getByRole("button", { name: "価格", exact: true }).click();
			await page.getByLabel("金額").fill("50");
			await page.waitForTimeout(400);
			await shot("price");
		},
	},
	"list-nomatch": {
		count: 12,
		run: async ({ page, go, shot }) => {
			await go("/menus?q=ピザ");
			await page.waitForTimeout(500);
			await shot();
		},
	},
	"list-reorder": {
		count: 12,
		run: async ({ page, go, shot }) => {
			await go("/menus");
			await page.getByRole("button", { name: "その他の操作" }).first().click();
			await page.waitForTimeout(300);
			await shot("menu");
			await page.getByRole("menuitem", { name: "並べ替える" }).click();
			await page.waitForTimeout(300);
			await shot();
		},
	},
	"list-viewer": {
		count: 12,
		options: { permissions: ["store:read", "menu:read", "menu:sold_out", "reservation:read"] as never },
		run: async ({ page, go, shot }) => {
			await go("/menus");
			await page.waitForTimeout(800);
			await shot();
		},
	},
	"list-shared": {
		count: 12,
		options: { isSharedDevice: true },
		run: async ({ page, go, shot }) => {
			await go("/menus");
			await page.waitForTimeout(800);
			await shot();
		},
	},
	"list-offline": {
		count: 12,
		run: async ({ page, go, shot, dishes }) => {
			await go("/menus");
			await page.getByText("刺身の盛り合わせ").first().waitFor();
			dishes.failOnce(/stock/, "cut");
			await page.context().setOffline(true);
			await page.waitForTimeout(500);
			await shot();
		},
	},
	"new-empty": {
		count: 3,
		run: async ({ page, go, shot }) => {
			await go("/menus/new");
			await nm(page).waitFor();
			await shot();
		},
	},
	"new-filled": {
		count: 3,
		run: async ({ page, go, shot, width }) => {
			await go("/menus/new");
			await nm(page).fill("鶏の唐揚げ");
			await page.waitForTimeout(700);
			await shot("candidate");
			await nm(page).fill("");
			await fillNew(page);
			await page.waitForTimeout(500);
			await shot();
			if (width < 800) {
				await page
					.getByRole("radio", { name: "お客様への表示" })
					.or(page.getByRole("tab", { name: "お客様への表示" }))
					.first()
					.click({ force: true });
				await page.waitForTimeout(400);
				await shot("preview");
			} else {
				await page.getByText("再生画面", { exact: true }).first().click();
				await page.waitForTimeout(300);
				await shot("player");
			}
		},
	},
	"new-errors": {
		count: 3,
		run: async ({ page, go, shot }) => {
			await go("/menus/new");
			await page.getByRole("button", { name: "登録する", exact: true }).click();
			await page.waitForTimeout(400);
			await shot();
		},
	},
	"new-video": {
		count: 3,
		run: async ({ page, go, shot }) => {
			await page.route("**/fake-upload/**", () => {});
			await go("/menus/new");
			await page
				.locator("input[type=file]")
				.first()
				.setInputFiles([file, { name: "a.mp4", mimeType: "video/mp4", buffer: VIDEO_2S }]);
			await page.waitForTimeout(1500);
			await shot();
		},
	},
	"new-savefail": {
		count: 3,
		run: async ({ page, go, shot, dishes }) => {
			await go("/menus/new");
			await fillNew(page);
			dishes.failOnce(/^POST \/menu-items$/, "cut");
			await page.waitForTimeout(400);
			await page.getByRole("button", { name: "登録する", exact: true }).click();
			await page.waitForTimeout(500);
			await shot();
		},
	},
	"new-offline": {
		count: 3,
		run: async ({ page, go, shot, dishes }) => {
			await go("/menus/new");
			await fillNew(page);
			await page.waitForTimeout(400);
			dishes.failOnce(/^POST \/menu-items$/, "cut");
			await page.context().setOffline(true);
			await page.getByRole("button", { name: "登録する", exact: true }).click();
			await page.waitForTimeout(700);
			await shot();
		},
	},
	"list-error": {
		count: 3,
		run: async ({ page, go, shot }) => {
			await page.route("**/menu-items", (r) =>
				r.fulfill({ status: 500, json: { success: false, data: null, code: "INTERNAL", errorCode: "INTERNAL" } }),
			);
			await go("/menus");
			await page.waitForTimeout(6000);
			await shot();
		},
	},
	edit: {
		count: 12,
		run: async ({ page, go, shot, dishes }) => {
			const it = dishes.item("鶏の唐揚げ");
			await go(`/menus/${it.id}`);
			await page.getByText("この料理のお客様の投稿").waitFor();
			await page.waitForTimeout(400);
			await shot();
			await page.locator("summary", { hasText: "詳しく設定する" }).click();
			await page.waitForTimeout(300);
			await shot("details", true);
		},
	},
	"edit-long": {
		count: 12,
		run: async ({ page, go, shot, dishes }) => {
			await go(`/menus/${dishes.catalog.items[1]!.id}`);
			await page.getByText("この料理のお客様の投稿").waitFor();
			await page.waitForTimeout(400);
			await shot();
		},
	},
	"edit-video": {
		count: 12,
		run: async ({ page, go, shot, dishes }) => {
			const id = dishes.catalog.items[2]!.id;
			dishes.editByOthers(id, {
				media: [mediaOf(2), { ...mediaOf(3, { status: "failed", durationMs: null }) }].map((m) => ({
					...m,
					thumbnailUrl: "/dish-img/c-karaage.webp",
					imageUrl: "/dish-img/c-karaage.webp",
				})),
			});
			await go(`/menus/${id}`);
			await page.waitForTimeout(900);
			await shot();
		},
	},
	"edit-conflict": {
		count: 12,
		run: async ({ page, go, shot, dishes }) => {
			const { id } = dishes.item("鶏の唐揚げ");
			await go(`/menus/${id}`);
			await page.getByLabel("価格", { exact: true }).fill("720");
			dishes.editByOthers(id, { priceAmount: 700 });
			await page.getByRole("button", { name: "保存する" }).click();
			await page.waitForTimeout(600);
			await shot();
		},
	},
	import: {
		count: 3,
		run: async ({ page, go, shot }) => {
			await go("/menus/import");
			await page.waitForTimeout(600);
			await shot();
		},
	},
	"import-table": {
		count: 3,
		run: async ({ page, go, shot }) => {
			await go("/menus/import");
			await page
				.locator("input[type=file]")
				.first()
				.setInputFiles({
					name: "メニュー.xlsx",
					mimeType: "",
					buffer: workbookFile([
						["見出し", "料理名", "価格", "備考"],
						["揚げ物", "鶏の唐揚げ", 680, "人気"],
						["揚げ物", "揚げ出し豆腐", 520, ""],
						["飲み物", "生ビール", 580, ""],
					]),
				});
			await page.waitForTimeout(900);
			await shot();
		},
	},
	"import-review": {
		count: 3,
		run: async ({ page, go, shot }) => {
			await go("/menus/import");
			await page.locator("input[type=file]").first().setInputFiles([file]);
			await page.getByText("確認が必要な料理").first().waitFor();
			await page.waitForTimeout(500);
			await shot();
			await shot("full", true);
		},
	},
	"import-done": {
		count: 3,
		run: async ({ page, go, shot }) => {
			await go("/menus/import");
			await paste(page, "【一品料理】\nポテトサラダ 460\nだし巻き卵 580円");
			await page.waitForTimeout(700);
			await page.getByRole("button", { name: /^候補をすべて/ }).click();
			await page.waitForTimeout(300);
			await shot("full", true);
			await page.getByRole("button", { name: "2品を登録する" }).first().click();
			await page.waitForTimeout(800);
			await shot();
		},
	},
	courses: {
		count: 3,
		run: async ({ page, go, shot }) => {
			await go("/courses");
			await page.waitForTimeout(800);
			await shot();
		},
	},
	photos: {
		count: 3,
		run: async ({ page, go, shot }) => {
			await go("/photos");
			await page.waitForTimeout(800);
			await shot();
		},
	},
};
for (const { w, h } of WIDTHS) {
	if (process.env.W && !process.env.W.split(",").includes(String(w))) continue;
	for (const [name, scene] of Object.entries(SCENES)) {
		if (only && !only.some((o) => (o.endsWith("*") ? name.startsWith(o.slice(0, -1)) : name === o))) continue;
		test(`${w} ${name}`, async ({ browser, guard, baseURL }) => {
			guard.allow(/./);
			void NETWORK_NOISE;
			void expect;
			const context = await browser.newContext({
				viewport: { width: w, height: h },
				deviceScaleFactor: w === 390 ? 2 : 1,
				hasTouch: w < 1200,
				isMobile: w === 390,
				locale: "ja-JP",
				timezoneId: "Asia/Tokyo",
				baseURL,
				serviceWorkers: "block",
			});
			const page = await context.newPage();
			const s = await shop(page, scene.count, scene.options);
			await scene.run({
				page,
				...s,
				width: w,
				shot: async (suffix, full) => {
					await page.evaluate(() => document.fonts.ready);
					if (full) {
						await page.setViewportSize({
							width: w,
							height: Math.min(4000, await page.locator("#main").evaluate((e) => e.scrollHeight + 160)),
						});
						await page.waitForTimeout(300);
					}
					await page.screenshot({
						path: `${OUT}${name}${suffix ? `-${suffix}` : ""}-${w}.png`,
						animations: "disabled",
					});
					if (full) await page.setViewportSize({ width: w, height: h });
				},
			});
			await context.close();
		});
	}
}
