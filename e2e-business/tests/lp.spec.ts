import type { Locator, Page, Route } from "@playwright/test";
import { createLeadInput, type LeadView } from "@shared/contracts/leads";
import { expectAccessible, expectTidy } from "../support/checks";
import { openStore } from "../support/store";
import { expect, NETWORK_NOISE, test } from "../support/test";

/** 店舗向けサイト（紹介・見本の台帳・お問い合わせと申込みのフォーム）と、運営の「導入の申込み」 */
const inspect = async (page: Page, project: string, shot: string) => {
	await page.evaluate(() => document.fonts.ready);
	if (process.env.SHOTS) {
		// 後回しにした画像を読み込ませてから、全体を撮る
		for (const image of await page.locator("img").all()) await image.scrollIntoViewIfNeeded().catch(() => {});
		await page.evaluate(() => scrollTo(0, 0));
		await page.screenshot({ path: `shots/lp-${shot}/${project}.png`, animations: "disabled", fullPage: true });
	}
	await expectTidy(page);
	await expectAccessible(page);
};

for (const [name, path] of [
	["home", "/"],
	["privacy", "/privacy"],
	["terms", "/terms"],
] as const) {
	test(`店舗向けサイト / ${name}`, async ({ page }, info) => {
		await page.goto(path);
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
		await inspect(page, info.project.name, name);
	});
}

/** 実際の料金ではない、試験用の値。リンクの形式は app-business/app/features/lp/devPricing.server.tsx */
const PRICES = {
	base: 11_100,
	baseWithSite: 22_200,
	pos: 3_300,
	posWithSite: 4_400,
	supportMonthly: 555,
	supportMonths: 6,
	couponMonthly: 777,
	couponPerParty: 88,
	couponIntervalDays: 9,
	creatorShare: 10,
	contractMonths: 11,
	startDay: 13,
	siteControllerProvisional: true,
};
const PRICED_HOME = `/#pricing=${Buffer.from(JSON.stringify(PRICES)).toString("base64url")}`;
const section = (page: Page, id: string) => page.locator(`section#${id}`);
/** 料金の計算の欄。パソコンでは独立した節、スマートフォンでは料金の節の折りたたむ欄の中にある */
async function openSimulation(page: Page) {
	const summary = page.locator("#price-sim:not([open]) > summary:visible");
	if ((await summary.count()) > 0) await summary.click();
	return page.locator("[data-price]:visible");
}
/** スマートフォンの構成では、詳しい内容を折りたたんでいる。閉じている欄があれば、利用者と同じ操作で開く */
async function unfold(area: Locator) {
	const closed = area.locator("details.fold:not([open]) > summary:visible");
	while ((await closed.count()) > 0) await closed.first().click();
}

test("料金の設定が無い場合は、料金の節も金額も入口も出さない", async ({ page }) => {
	await page.goto("/");
	for (const id of ["price", "benefit", "sim"]) await expect(section(page, id)).toHaveCount(0);
	await expect(page.getByRole("link", { name: "料金", exact: true })).toHaveCount(0);
	expect(await page.locator("body").innerText()).not.toMatch(/[¥￥]|(?<![\d,])[1-9][\d,]*円|月額|\{\w+\}/);
});

test("開発環境では、リンクで渡した料金を表示し、URL に残さない @smoke", async ({ page }, info) => {
	await page.goto(PRICED_HOME);
	await expect(page).toHaveURL(/\/$/);
	await expect(section(page, "price")).toContainText("22,200円（仮）");
	await expect(section(page, "benefit")).toContainText("555");
	await expect(section(page, "benefit")).toContainText("残りの90%を当社の運営費に");
	await expect(section(page, "price")).toContainText("契約は11か月単位で、解約金はありません。");
	await expect(section(page, "price")).toContainText("（仮）の金額は確定前です。");
	expect(await page.locator("body").innerText()).not.toMatch(/\{\w+\}/);
	await inspect(page, info.project.name, "priced");
	// 同じタブで開き直しても表示する
	await page.goto("/");
	await expect(section(page, "sim")).toHaveCount(1);
});

test("料金シミュレーションの条件が、見積もりの依頼に引き継がれる", async ({ page }) => {
	await page.route("**/v1/business/leads", accepted);
	await page.goto(PRICED_HOME);
	const sim = await openSimulation(page);
	const total = sim.getByRole("status").filter({ hasText: "円" });
	await expect(total).toHaveText("11,100円");
	await sim.getByRole("button", { name: "増やす" }).click();
	await sim.getByRole("group", { name: "POSとの連携" }).getByRole("button", { name: "する" }).click();
	await sim.getByRole("group", { name: "サイトコントローラー" }).getByRole("button", { name: "あり" }).click();
	await expect(total).toHaveText("8,800円（仮）");
	await expect(sim).toContainText("4,400円（仮） × 2店舗");
	await expect(sim).toContainText("9,680円（仮）");
	await expect(sim).toContainText("対応するPOS・グルメサイトかどうかを");
	await sim.getByRole("link", { name: "この条件で見積もりを依頼する" }).click();
	await expect(page).toHaveURL(/#join$/);
	const type = page.getByRole("combobox", { name: "ご用件" });
	await expect(type).toHaveValue("estimate");
	const conditions = "店舗数 2店舗、POSとの連携 する、サイトコントローラー あり";
	await expect(page.getByText(`見積もりの条件: ${conditions}`)).toBeVisible();
	await fill(page);
	const request = page.waitForRequest("**/v1/business/leads");
	await send(page).click();
	expect(createLeadInput.parse((await request).postDataJSON()).message).toBe(
		`ご用件: 見積もりの依頼\n見積もりの条件: ${conditions}`,
	);
});

test("準備中の連携を選択した場合は、利用開始日の代わりに、準備中であることを表示する", async ({ page }) => {
	await page.goto(PRICED_HOME);
	const sim = await openSimulation(page);
	const choose = (group: string, name: string) =>
		sim.getByRole("group", { name: group }).getByRole("button", { name, exact: true }).click();
	const start = sim.getByText("お申し込みの翌月13日から利用でき、料金も同じ日に発生します。").locator("visible=true");
	const soon = sim.getByText(/は、提供の準備中です。/).locator("visible=true");
	const after = "は、提供の準備中です。利用開始日と料金の発生日は、対応の確認後にご案内します。";
	for (const [pos, site, names] of [
		["する", "なし", "POS連携"],
		["しない", "あり", "サイトコントローラー"],
		["する", "あり", "POS連携とサイトコントローラー"],
		["しない", "なし", null],
	] as const) {
		await choose("POSとの連携", pos);
		await choose("サイトコントローラー", site);
		await expect(start).toHaveCount(names ? 0 : 1);
		if (names) await expect(soon).toHaveText(`${names}${after}`);
		else await expect(soon).toHaveCount(0);
	}
});

test("ボタンごとに、用件を選択した状態でフォームを開く", async ({ page }) => {
	await page.goto(PRICED_HOME);
	const type = page.getByRole("combobox", { name: "ご用件" });
	const contact = section(page, "contact");
	for (const [area, name, value] of [
		[contact, "資料を請求する", "doc"],
		[contact, "お問い合わせをする", "ask"],
		[section(page, "price"), "POS連携について相談する", "pos"],
		[section(page, "flow"), "予約台帳を申し込む", "apply"],
	] as const) {
		await unfold(area);
		await area.getByRole("link", { name }).click();
		await expect(page).toHaveURL(/#join$/);
		await expect(type, name).toHaveValue(value);
	}
	await page.goto("/?type=doc#join");
	await expect(type).toHaveValue("doc");
});

test("以前の URL は、トップページの該当する節へ移動し、広告の計測の値を残す", async ({ page }) => {
	for (const [path, hash] of [
		["/features", "functions"],
		["/flow", "flow"],
		["/pricing", "contact"],
	] as const) {
		await page.goto(`${path}?utm_source=flyer`);
		await page.waitForURL(new RegExp(`/\\?utm_source=flyer#${hash}$`));
		await expect(section(page, hash)).toBeInViewport();
	}
});

test("5 つの幅で、横にはみ出さず、画像がすべて表示される", async ({ page }, info) => {
	test.skip(info.project.name !== "pc", "幅を変えて確認するため、1 回だけ実行する");
	test.slow();
	for (const width of [360, 390, 768, 1024, 1280]) {
		await page.setViewportSize({ width, height: 900 });
		await page.goto(PRICED_HOME);
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
		await page
			.locator("main details")
			.evaluateAll((all) => all.forEach((item) => ((item as HTMLDetailsElement).open = true)));
		const spill = await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
		);
		expect(spill, `幅 ${width}`).toBe(0);
		for (const image of await page.locator("img:visible").all()) await image.scrollIntoViewIfNeeded();
		const broken = () =>
			page.evaluate(() =>
				[...document.images]
					.filter((image) => image.checkVisibility() && !(image.complete && image.naturalWidth > 0))
					.map((image) => image.src),
			);
		await expect.poll(broken, { message: `幅 ${width}` }).toEqual([]);
	}
});

test("サイトの中のリンクは、すべて開ける", async ({ page, request }) => {
	const checked = new Set<string>();
	for (const path of [PRICED_HOME, "/privacy", "/demo"]) {
		await page.goto(path);
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
		const links = await page.locator("a[href]").evaluateAll((all) => all.map((link) => link.getAttribute("href")!));
		for (const href of new Set(links)) {
			if (href.startsWith("#")) await expect(page.locator(href), href).toHaveCount(1);
			else if (href.startsWith("/")) checked.add(href);
			else expect(href).toMatch(/^https:\/\/app\.nanitabeyo\.net/);
		}
	}
	for (const href of checked) {
		const { pathname, hash } = new URL(href, "https://site.example");
		expect((await request.get(pathname)).status(), href).toBe(200);
		if (!hash) continue;
		await page.goto(pathname);
		await expect(page.locator(hash), href).toHaveCount(1);
	}
});

test("スマートフォン: メニュー・項目の切り替え・質問・下部のボタンを操作できる", async ({ page }, info) => {
	test.skip(info.project.name !== "phone", "スマートフォンの構成だけにある");
	await page.goto("/");
	const bar = page.locator("#bottom-bar");
	await expect(bar).toBeHidden();
	await page.locator("#menu summary").click();
	await expectTidy(page);
	await page.getByRole("navigation", { name: "メニュー" }).getByRole("link", { name: "よくあるご質問" }).click();
	await expect(page.locator("#menu")).not.toHaveAttribute("open");
	const faq = section(page, "faq");
	await expect(faq).toBeInViewport();
	await expect(faq.locator("details:visible")).toHaveCount(3);
	await faq.getByRole("button", { name: /件をすべて表示する/ }).click();
	expect(await faq.locator("details:visible").count()).toBeGreaterThan(3);

	const tab = page.getByRole("button", { name: "サイト連携" });
	await tab.click();
	await expect(tab).toHaveAttribute("aria-pressed", "true");
	await expect(page.getByRole("heading", { name: /複数グルメサイトの/ })).toBeInViewport();
	// 質問の節では、お問い合わせの節も画面に入るため、下部のボタンを表示しない
	await expect(bar).toBeVisible();

	const all = section(page, "functions").locator("details:visible");
	await all.getByText("すべて表示する").click();
	// 連携サービスは、提供の準備中であることとともに、全機能の一覧の最後に書く
	await expect(all.getByRole("heading", { name: "連携サービス" })).toBeVisible();
	await expect(all.getByText("提供準備中")).toHaveCount(2);
	await all.getByRole("button", { name: "閉じる" }).click();
	await expect(all).not.toHaveAttribute("open");
	await expect(all.locator("summary")).toBeFocused();

	// フォームは、用件を選択するまで表示しない。表示した後は、ほかの節へ移動しても閉じない
	await expect(send(page)).toBeHidden();
	await section(page, "contact").getByRole("link", { name: "お問い合わせをする" }).click();
	await expect(page.getByRole("heading", { name: /内容の入力/ })).toBeInViewport();
	// 申込みのボタンが並ぶ節と、フォームの上には重ねない
	await send(page).scrollIntoViewIfNeeded();
	await expect(bar).toBeHidden();
	await page.locator("#menu summary").click();
	await page.getByRole("navigation", { name: "メニュー" }).getByRole("link", { name: "よくあるご質問" }).click();
	await expect(page).toHaveURL(/#faq$/);
	await expect(send(page)).toBeVisible();
});

test("スマートフォン: 料金の枠から、予約台帳を申し込める", async ({ page }, info) => {
	test.skip(info.project.name !== "phone", "スマートフォンの構成だけにある");
	await page.goto(PRICED_HOME);
	const price = section(page, "price");
	// 欄を開かなくても、税込の月額・契約の条件・料金の発生日が分かる
	const plan = price.locator(".fee-ledger");
	await expect(plan).toContainText("税込 12,210円");
	for (const [name, value] of [
		["契約", ["11か月単位"]],
		["解約金", ["なし"]],
		["利用と料金の開始", ["お申し込みの翌月13日", "13日のお申し込みは当日から"]],
	] as const) {
		const row = plan.locator(".terms div").filter({ has: page.getByText(name, { exact: true }) });
		await expect(row.locator("dd"), name).toHaveText([...value]);
	}
	await expect(price.getByText("POS連携・サイトコントローラーを追加する場合")).toBeVisible();
	// 月の初日に申し込む場合は当日から始まることを、ご利用の流れでも、欄を開かない状態で示す
	const flow = section(page, "flow").locator(".start");
	await expect(flow.getByText("13日のお申し込みは当日から始まります。")).toBeVisible();
	// 詳しい説明は、申込みの手順の欄と、計算の結果に書く
	const exception = page.getByText(/13日のお申し込みは、当日から利用でき/).locator("visible=true");
	await expect(exception).toHaveCount(0);
	await unfold(section(page, "flow"));
	await expect(exception).toHaveCount(1);
	await unfold(price);
	await expect(exception).toHaveCount(2);
	await plan.getByRole("link", { name: "予約台帳を申し込む" }).first().click();
	await expect(page.getByRole("combobox", { name: "ご用件" })).toHaveValue("apply");
	await expect(send(page)).toBeVisible();
});

test("スマートフォン: 料金を計算するリンクから移動すると、計算の欄が開いている", async ({ page }, info) => {
	test.skip(info.project.name !== "phone", "スマートフォンの構成だけにある");
	await page.goto(PRICED_HOME);
	const more = page.locator("#price-sim").getByRole("button", { name: "増やす" });
	await expect(more).toBeHidden();
	await section(page, "contact").getByRole("link", { name: "料金シミュレーションをする" }).click();
	await expect(more).toBeInViewport();
	// 料金シミュレーションの節（パソコンだけにある）へのリンクからも、同じ欄が開く
	await page.goto("/privacy");
	await page.goto("/#sim");
	await expect(more).toBeInViewport();
});

test("スマートフォン: 最初の画面に、見出し・料理の写真・掲載料・申込みのボタンが収まる", async ({ page }, info) => {
	test.skip(info.project.name !== "phone", "スマートフォンの構成だけにある");
	for (const [width, height, title] of [
		[390, 844, 36],
		[360, 740, 33],
		[390, 664, 36],
	] as const) {
		await page.setViewportSize({ width, height });
		await page.goto(PRICED_HOME);
		await page.evaluate(() => document.fonts.ready);
		const size = `${width}×${height}`;
		const first = page.locator("#hero .lp-sp");
		const heading = first.getByRole("heading", { level: 1 });
		const fontSize = await heading.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
		expect(fontSize, size).toBeGreaterThanOrEqual(title);
		await expect(first.getByRole("link", { name: "無料で掲載する" })).toBeInViewport({ ratio: 1 });
		await expect(first.locator(".btn:visible")).toHaveCount(1);
		await expect(first.getByText("0円")).toHaveCount(1);
		// 申込みのボタンに隠れる部分を除いた高さ
		const image = await first.getByRole("img", { name: /もつ鍋 湯けむり/ }).boundingBox();
		const button = await first.getByRole("link", { name: "無料で掲載する" }).boundingBox();
		expect((button!.y - image!.y) / height, size).toBeGreaterThanOrEqual(0.45);
	}
});

const openAll = (page: Page) =>
	page.locator("main details").evaluateAll((all) => all.forEach((item) => ((item as HTMLDetailsElement).open = true)));

test("スマートフォン: 折りたたむ欄とフォームをすべて開いても、文字の色と操作の大きさが基準を満たす", async ({
	page,
}, info) => {
	test.skip(info.project.name !== "phone", "スマートフォンの構成だけにある");
	await page.goto(PRICED_HOME);
	await openAll(page);
	await section(page, "contact").getByRole("link", { name: "お問い合わせをする" }).click();
	await expect(send(page)).toBeVisible();
	await inspect(page, info.project.name, "opened");
});

test("スマートフォン: 節の余白と文字の大きさがそろい、全体の長さが上限に収まる", async ({ page }, info) => {
	test.skip(info.project.name !== "phone", "スマートフォンの構成だけにある");
	// 幅 360px は、余白と文字の大きさを保つため、上限を 14 画面とする
	for (const [width, height, screens] of [
		[390, 844, 13],
		[360, 740, 14],
	] as const) {
		await page.setViewportSize({ width, height });
		await page.goto(PRICED_HOME);
		await page.evaluate(() => document.fonts.ready);
		const length = await page.evaluate(() => document.documentElement.scrollHeight);
		expect(length / height, `${width}×${height}`).toBeLessThanOrEqual(screens);
	}
	await openAll(page);
	await section(page, "contact").getByRole("link", { name: "お問い合わせをする" }).click();
	for (const width of [390, 360]) {
		await page.setViewportSize({ width, height: 844 });
		const problems = await page.evaluate(() => {
			const px = (element: Element, name: string) =>
				Number.parseFloat(getComputedStyle(element).getPropertyValue(name));
			const found: string[] = [];
			// 最初の画面と、続けて表示する予約台帳の料金は、同じ色の面の中で余白を分けている
			const sections = [...document.querySelectorAll("main > section")]
				.map((item) => (item.matches(".join") ? item : item.querySelector(".lp-sp .sec")))
				// パソコンだけにある節を除く
				.filter((item) => item !== null)
				.filter((item) => !item.matches(".first"));
			for (const item of sections) {
				const name = item.className;
				// 端まで広げた写真で始まる節と終わる節は、写真の端から文字・ボタンまでを測る
				const photo = item.querySelector(".photo")?.getBoundingClientRect();
				const isFirst = photo && Math.abs(photo.top - item.getBoundingClientRect().top) < 1;
				const top = isFirst
					? item.querySelector("h2")!.getBoundingClientRect().top - photo.top
					: px(item, "padding-top");
				const bottom =
					photo && !isFirst
						? photo.bottom - item.querySelector(".photo .btn")!.getBoundingClientRect().bottom
						: px(isFirst ? item.lastElementChild! : item, "border-bottom-width") +
							px(isFirst ? item.lastElementChild! : item, "margin-bottom") +
							px(item, "padding-bottom");
				if (bottom < 64) found.push(`${name}: 下の余白 ${bottom}px`);
				if (!item.matches(".pains") && top < 64) found.push(`${name}: 上の余白 ${top}px`);
				const bodies =
					".body, .lead, .voices p, .fee-listing > p, .fee-ledger > p, .perk-list p, .start > p, .start li p, .step-icon + div p, .conditions p";
				for (const body of item.querySelectorAll(bodies)) {
					const size = px(body, "font-size");
					// 金額・札・注記と、短い文を太字で書く吹き出しは、行間の対象から除く
					if (body.matches(".amount, .perk-amount, .tax, .tag, .is-soon")) continue;
					const line = body.matches(".voices p") ? 1.5 : 1.75;
					if (size < 16 || px(body, "line-height") / size < line) found.push(`${name}: 本文 ${size}px`);
				}
				for (const title of item.querySelectorAll("h2")) {
					const next = title.nextElementSibling ?? title.parentElement!.nextElementSibling!;
					// 写真に重ねる見出しは、上の余白だけを測る
					if (title.closest(".photo")) continue;
					const gap = next.getBoundingClientRect().top - title.getBoundingClientRect().bottom;
					// 予約台帳の料金（.intro）は、直下の画面の説明として、間を詰めている
					if (!title.closest(".intro") && gap < 28) found.push(`${name}: 見出しと内容の間 ${gap}px`);
				}
				// 最後の申込みは、写真の上に、見出しとボタンだけを置く
				const last = item.querySelector(".photo h3 + .btn");
				if (last) {
					const gap = last.getBoundingClientRect().top - last.previousElementSibling!.getBoundingClientRect().bottom;
					if (gap < 28) found.push(`${name}: 申込みの見出しとボタンの間 ${gap}px`);
				}
				for (const text of item.querySelectorAll("p, b, span, small, dt, dd, li, th, td, summary, button, a")) {
					const isWritten = [...text.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim());
					if (isWritten && text.checkVisibility() && px(text, "font-size") < 13)
						found.push(`${name}: 「${text.textContent!.slice(0, 12)}」 ${px(text, "font-size")}px`);
				}
			}
			return found;
		});
		expect(problems, `幅 ${width}`).toEqual([]);
	}
});

test("スマートフォン: 折りたたむ欄をすべて開いても、文字が枠と画面の端に近づきすぎない", async ({ page }, info) => {
	test.skip(info.project.name !== "phone", "スマートフォンの構成だけにある");
	await page.goto(PRICED_HOME);
	await page.evaluate(() => document.fonts.ready);
	await openAll(page);
	for (const width of [360, 375, 390]) {
		await page.setViewportSize({ width, height: 844 });
		const problems = await page.evaluate(() => {
			// 端末の画面の外まで続けて見せる画像と、横に送る項目の一覧を除く
			const all = [...document.querySelectorAll("main .lp-sp *")].filter(
				(item) => item.checkVisibility() && !item.closest(".carousel, .first-stage, .device, img, svg"),
			);
			const outside = all.filter((item) => {
				const { left, right } = item.getBoundingClientRect();
				return left < -0.5 || right > innerWidth + 0.5;
			});
			const frames = ".voices p, .answers .text, .outage, .fee-listing, .fee-ledger, .perk-list, .faq-list, .talk ul";
			const close = all.flatMap((item) => {
				const box = item.closest(frames);
				if (!box) return [];
				// 枠の線（地の色の帯を含む）を除いた、内側の範囲
				const start = box.getBoundingClientRect().left + box.clientLeft;
				const end = start + box.clientWidth;
				const texts = [...item.childNodes].filter((node) => node.nodeType === 3 && node.textContent!.trim());
				return texts.filter((node) => {
					const range = document.createRange();
					range.selectNodeContents(node);
					const { left, right } = range.getBoundingClientRect();
					return left - start < 19.5 || end - right < 19.5;
				});
			});
			return [
				...outside.map((item) => `画面の外: ${item.tagName}.${item.className}`),
				...close.map((node) => `枠の余白: ${node.textContent!.slice(0, 16)}`),
			];
		});
		expect(problems, `幅 ${width}`).toEqual([]);
	}
});

test("スマートフォン: 文字の幅がブラウザの違いでわずかに広がっても、改行が増えない", async ({ page }, info) => {
	test.skip(info.project.name !== "phone", "スマートフォンの構成だけにある");
	await page.goto(PRICED_HOME);
	await page.evaluate(() => document.fonts.ready);
	for (const width of [360, 375, 390, 393]) {
		await page.setViewportSize({ width, height: 844 });
		const wrapped = await page.evaluate(() => {
			const items = [...document.querySelectorAll<HTMLElement>("main .lp-sp *")].filter(
				(item) =>
					item.offsetHeight && [...item.childNodes].some((node) => node.nodeType === 3 && node.textContent?.trim()),
			);
			const before = items.map((item) => item.offsetHeight);
			const spacing = items.map((item) => Number.parseFloat(getComputedStyle(item).letterSpacing) || 0);
			items.forEach((item, index) => (item.style.letterSpacing = `${spacing[index]! + 0.08}px`));
			const found = items
				.filter((item, index) => item.offsetHeight !== before[index])
				.map((item) => item.textContent!.trim());
			for (const item of items) item.style.letterSpacing = "";
			return found;
		});
		expect(wrapped, `幅 ${width}`).toEqual([]);
	}
});

test("スマートフォン: 吹き出し・通信の結果・アプリの画面・解決の札に、余白があり、文字が重ならない", async ({
	page,
}, info) => {
	test.skip(info.project.name !== "phone", "スマートフォンの構成だけにある");
	await page.goto(PRICED_HOME);
	await page.evaluate(() => document.fonts.ready);
	for (const width of [360, 375, 390]) {
		await page.setViewportSize({ width, height: 844 });
		const problems = await page.evaluate(() => {
			const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(`main .lp-sp ${selector}`)];
			const size = (item: Element) => Number.parseFloat(getComputedStyle(item).fontSize);
			const text = (item: Element) => {
				const range = document.createRange();
				range.selectNodeContents(item);
				return range.getBoundingClientRect();
			};
			const found: string[] = [];
			const need = (isMet: boolean, name: string) => !isMet && found.push(name);
			const voices = all(".voices p");
			need(voices.length === 4, "吹き出しの数");
			const frame = document.querySelector(".lp-sp .voices")!.getBoundingClientRect();
			for (const item of all(".voices li > *")) {
				const { left, right } = item.getBoundingClientRect();
				need(left - frame.left >= 20 && frame.right - right >= 20, `お悩みの枠の余白: ${item.tagName}`);
			}
			voices.forEach((item, index) => {
				const box = item.getBoundingClientRect();
				need(size(item) >= 16, `吹き出し ${index}: 文字`);
				need(text(item).left - box.left >= 20 && box.right - text(item).right >= 20, `吹き出し ${index}: 余白`);
				const next = voices[index + 1]?.getBoundingClientRect();
				need(!next || next.top - box.bottom >= 16, `吹き出し ${index}: 間隔`);
			});
			const results = all(".outage .terms div");
			need(results.length === 2, "通信の結果の数");
			for (const row of results) {
				const [name, value] = [row.querySelector("dt")!, row.querySelector("dd")!];
				need(size(name) >= 15 && size(value) >= 15, `${name.textContent}: 文字`);
				need(text(name).left >= 16 && innerWidth - text(value).right >= 16, `${name.textContent}: 余白`);
				// 項目と値を同じ行に置く
				need(text(value).left - text(name).right >= 8, `${name.textContent}: 項目と値の間`);
				need(Math.abs(text(value).top - text(name).top) < 4, `${name.textContent}: 行`);
			}
			const screens = all(".about .screen").map((item) => item.getBoundingClientRect());
			need(screens.length === 3, "アプリの画面の数");
			need(screens[2]!.left - screens[1]!.right >= 16, "アプリの画面の間隔");
			const answers = all(".answers article");
			need(answers.length === 5, "解決の項目の数");
			for (const item of answers) {
				const title = item.querySelector("h3")!;
				const tags = [...item.querySelectorAll(".tags > *")];
				const shot = item.querySelector(".shot")!.getBoundingClientRect();
				for (const tag of tags) {
					const box = tag.getBoundingClientRect();
					need(box.top >= shot.bottom && box.bottom <= title.getBoundingClientRect().top, `${title.textContent}: 札`);
					need(text(tag).height < size(tag) * 2, `${title.textContent}: 札の折り返し`);
				}
			}
			return found;
		});
		expect(problems, `幅 ${width}`).toEqual([]);
	}
});

test.describe("JavaScript が動かない場合", () => {
	test.use({ javaScriptEnabled: false });
	test("よくあるご質問を、すべて読める", async ({ page }) => {
		await page.goto("/");
		const list = section(page, "faq").locator(".faq-list:visible");
		const total = await list.locator("details").count();
		expect(total).toBeGreaterThan(3);
		await expect(list.locator("details:visible")).toHaveCount(total);
		await expect(list.getByRole("button")).toHaveCount(0);
		await list.locator("summary").last().click();
		await expect(list.locator("details").last().locator("p")).toBeVisible();
	});
});

test("スマートフォン: デモの画面の見本を選択すると、デモ画面が開く", async ({ page }, info) => {
	test.skip(info.project.name !== "phone", "スマートフォンの構成だけにある");
	await page.goto("/");
	const demo = section(page, "demo");
	const link = demo.getByRole("link").locator("visible=true");
	await expect(link).toHaveCount(1);
	await expect(link).toContainText("デモ画面を操作する");
	const screen = demo.getByRole("img", { name: /予約台帳のフロア/ });
	// 画面の見本は、見出しとともに端末の枠の中に入れ、画面の端まで広げない
	for (const width of [360, 375, 390]) {
		await page.setViewportSize({ width, height: 844 });
		const frame = await link.locator(".screen").evaluate((element) => {
			const { left, right } = element.getBoundingClientRect();
			return { left, right: innerWidth - right, border: Number.parseFloat(getComputedStyle(element).borderLeftWidth) };
		});
		expect(frame.left, `幅 ${width}`).toBeGreaterThanOrEqual(20);
		expect(frame.right, `幅 ${width}`).toBeGreaterThanOrEqual(20);
		expect(frame.border, `幅 ${width}`).toBeGreaterThanOrEqual(5);
		// 画像の中の最も小さい文字は 13px（撮影した幅は 3 倍で 1006px）
		expect((13 * 3 * (await screen.boundingBox())!.width) / 1006, `幅 ${width}`).toBeGreaterThanOrEqual(12);
	}
	await screen.click();
	await expect(page).toHaveURL(/\/app\/demo\/ledger/);
});

test("スマートフォン: 下部のボタンは、同じボタンが画面の中にある間は表示しない", async ({ page }, info) => {
	test.skip(info.project.name !== "phone", "スマートフォンの構成だけにある");
	await page.goto(PRICED_HOME);
	const bar = page.locator("#bottom-bar");
	// 下部に固定する 2 つのボタンと、同じ操作のボタンがある節
	for (const [id, name] of [
		["demo", "デモ画面を操作する"],
		["price", "無料で掲載する"],
	] as const) {
		// 同じボタンが無く、お問い合わせの節も画面に入らない位置
		await section(page, "flow").getByRole("heading", { level: 2 }).locator("visible=true").scrollIntoViewIfNeeded();
		await expect(bar).toBeVisible();
		await section(page, id).locator(".btn:visible").filter({ hasText: name }).scrollIntoViewIfNeeded();
		await expect(bar, name).toBeHidden();
	}
});

test("予約台帳のデモで、通信が切れた場合の動作を確認し、元に戻せる", async ({ page }) => {
	await page.goto("/");
	// 幅により、手順または本文に書く
	await expect(
		section(page, "demo")
			.getByText(/通信が切れた場合の動作/)
			.locator("visible=true"),
	).toHaveCount(1);
	await page.goto("/app/demo/ledger");
	const offline = page.getByTestId("strip-offline");
	await page.getByRole("button", { name: "通信が切れた場合を確認する" }).click();
	await expect(offline).toContainText("インターネットに接続されていません");
	await expectTidy(page);
	await page.getByRole("button", { name: "オンラインに戻す" }).click();
	await expect(offline).toHaveCount(0);
});

test("見本の台帳で、予約を登録すると配席が変わり、元に戻せる @smoke", async ({ page }, info) => {
	const requests: string[] = [];
	page.on("request", (sent) => new URL(sent.url()).pathname.startsWith("/v1/") && requests.push(sent.url()));
	await page.goto("/demo");
	const lane = (name: string, moved: string) =>
		page.locator("[data-card]").filter({ hasText: name }).filter({ hasText: moved });
	const status = page.getByRole("status").first();
	await page.getByRole("button", { name: "6名・19:00の予約を登録する" }).click();
	await expect(status).toContainText("林 浩二 様（2名）の卓を T7 から T3 に変更しました");
	await expect(lane("林 浩二", "T7 から移動")).toBeInViewport();
	await inspect(page, info.project.name, "demo");
	await page.getByRole("button", { name: "加藤様の来店時刻を19:00に変更する" }).click();
	await expect(status).toContainText("吉田 彩香 様（3名）の卓を T4 から T6 に変更しました");
	await expect(lane("吉田 彩香", "T4 から移動")).toBeInViewport();
	const undo = page.getByRole("button", { name: "元に戻す" });
	await undo.click();
	await expect(status).toContainText("配席を元に戻しました");
	await undo.click();
	await expect(undo).toBeDisabled();
	await expect(page.locator("[data-card]").filter({ hasText: "新しい予約" })).toHaveCount(0);
	// 同じ操作をもう一度できる
	await page.getByRole("button", { name: "6名・19:00の予約を登録する" }).click();
	await expect(status).toContainText("T7 から T3");
	expect(requests, "見本の操作は送信しない").toEqual([]);
});

const field = (page: Page, name: string) => page.getByRole("textbox", { name: new RegExp(`^${name}`) });
async function fill(page: Page) {
	await field(page, "店舗名").fill("炉ばた 見本");
	await field(page, "お名前").fill("見本 太郎");
	await field(page, "メールアドレス").fill("taro@example.com");
	await page.getByRole("checkbox", { name: "個人情報の取扱いに同意します。 必須" }).check();
}
const answer = (status: number, body: object) => (route: Route) => route.fulfill({ status, json: body });
const accepted = answer(202, { success: true, data: { accepted: true } });
const send = (page: Page) => page.getByRole("button", { name: "送信する" });

test.describe("導入の申込み", () => {
	test("入力して送信すると、1件だけ届き、受け付けたことを表示する @smoke", async ({ page }, info) => {
		const bodies: unknown[] = [];
		await page.route("**/v1/business/leads", async (route) => {
			bodies.push(route.request().postDataJSON());
			await new Promise((resolve) => setTimeout(resolve, 400));
			await accepted(route);
		});
		await page.goto("/?utm_source=flyer&utm_campaign=spring#join");
		await fill(page);
		await field(page, "電話番号").fill("０３-1234-5678");
		await field(page, "ご相談の内容").fill("14卓の店舗です。");
		// 続けて 2 回選択しても、送信は 1 回
		await send(page).dblclick();
		await expect(page.getByRole("heading", { name: "送信を受け付けました" })).toBeInViewport();
		await inspect(page, info.project.name, "sent");
		expect(bodies).toHaveLength(1);
		const lead = createLeadInput.parse(bodies[0]);
		expect(lead).toMatchObject({
			storeName: "炉ばた 見本",
			email: "taro@example.com",
			phone: "+81312345678",
			message: "ご用件: お問い合わせ\n14卓の店舗です。",
			hasConsented: true,
			website: "",
			landingPath: "/",
			utm: { source: "flyer", campaign: "spring" },
		});
		expect(page.url()).not.toContain("example.com");
	});

	test("入力が足りないときは、項目ごとに直し方を示し、送信しない", async ({ page }, info) => {
		let count = 0;
		await page.route("**/v1/business/leads", (route) => {
			count += 1;
			return accepted(route);
		});
		await page.goto("/#join");
		await field(page, "メールアドレス").fill("taro@example");
		await field(page, "電話番号").fill("123");
		await send(page).click();
		await expect(field(page, "店舗名")).toBeFocused();
		await expect(page.getByText("店舗名を入力してください。")).toBeVisible();
		await expect(page.getByText(/メールアドレスの形式を確認してください/)).toBeVisible();
		await expect(page.getByText(/市外局番から入力してください/)).toBeVisible();
		await expect(page.getByText(/同意する場合は、チェックを入れてください/)).toBeVisible();
		await inspect(page, info.project.name, "invalid");
		await field(page, "店舗名").fill("炉ばた 見本");
		await expect(page.getByText("店舗名を入力してください。")).toBeHidden();
		expect(count).toBe(0);
	});

	test("送信に失敗しても入力した内容が残り、もう一度送ると同じ申込みとして届く", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		const ids: string[] = [];
		const answers = [answer(500, { success: false }), answer(429, { success: false }), accepted];
		await page.route("**/v1/business/leads", (route) => {
			ids.push(route.request().postDataJSON().id);
			return answers[ids.length - 1]!(route);
		});
		await page.goto("/#join");
		await fill(page);
		await send(page).click();
		await expect(page.getByText(/送信できませんでした。入力した内容は残っています/)).toBeVisible();
		await expect(field(page, "店舗名")).toHaveValue("炉ばた 見本");
		await send(page).click();
		await expect(page.getByText(/1時間ほどおいて/)).toBeVisible();
		await send(page).click();
		await expect(page.getByRole("heading", { name: "送信を受け付けました" })).toBeVisible();
		expect(new Set(ids).size).toBe(1);
	});

	test("サーバーが受け付けなかった項目を示す", async ({ page, guard }) => {
		guard.allow(NETWORK_NOISE);
		const issues = [{ path: "phone", code: "custom", message: "invalid_phone" }];
		await page.route("**/v1/business/leads", answer(400, { success: false, details: { issues } }));
		await page.goto("/#join");
		await fill(page);
		await field(page, "電話番号").fill("0000000000");
		await send(page).click();
		await expect(field(page, "電話番号")).toBeFocused();
		await expect(page.getByText(/市外局番から入力してください/)).toBeVisible();
	});

	test("オフラインでは送信せず、入力した内容を残す", async ({ page, context }) => {
		await page.goto("/#join");
		await fill(page);
		// フォームの近くの画像を読み込み終えてから切断する。読み込みの途中で切れると、画像の取得の失敗が画面のエラーとして残る
		await page.waitForLoadState("networkidle");
		await context.setOffline(true);
		await send(page).click();
		await expect(page.getByText(/インターネットに接続されていないため/)).toBeVisible();
		await expect(field(page, "メールアドレス")).toHaveValue("taro@example.com");
	});
});

const NOW = Date.parse("2026-12-24T18:00:00+09:00");
const lead = (extra: Partial<LeadView>): LeadView => ({
	id: "00000000-0000-4000-8000-000000000001",
	status: "new",
	storeName: "炭火焼鳥と土鍋ごはん 灯り 三軒茶屋駅前本店 別館",
	contactName: "見本 太郎",
	email: "taro@example.com",
	phone: "+819012345678",
	message: "14卓の店舗です。\n使用中の台帳は紙のノートです。",
	operatorNote: null,
	landingPath: "/",
	referrerHost: "search.example",
	utm: { source: "flyer" },
	receivedAtMs: NOW - 86_400_000,
	firstRepliedAtMs: null,
	purgeAfterMs: NOW + 364 * 86_400_000,
	...extra,
});
async function openLeads(page: Page, items: LeadView[], isBroken = false) {
	const store = await openStore(page, { ledger: "one" });
	const sent: unknown[] = [];
	await page.route("**/v1/business/me", (route) =>
		route.fulfill({ json: { success: true, data: { ...store.me(), isOperator: true } } }),
	);
	await page.route("**/v1/admin/leads**", (route) => {
		if (isBroken) return route.fulfill({ status: 500, json: { success: false, code: "INTERNAL" } });
		if (route.request().method() === "PATCH") {
			sent.push(route.request().postDataJSON());
			return route.fulfill({ json: { success: true, data: items[0] } });
		}
		const status = new URL(route.request().url()).searchParams.get("status");
		return route.fulfill({
			json: { success: true, data: { items: status === "open" ? items : [], nextCursor: null } },
		});
	});
	await page.goto("/ops/leads");
	return sent;
}

test("運営は、申込みの内容を確認し、返信と対応の状況を記録できる", async ({ page }, info) => {
	const sent = await openLeads(page, [
		lead({}),
		lead({
			id: "00000000-0000-4000-8000-000000000002",
			status: "in_progress",
			storeName: null,
			contactName: null,
			email: null,
			phone: null,
			message: null,
		}),
	]);
	const card = page.getByRole("article").first();
	await expect(card).toContainText("090-1234-5678");
	await expect(card.getByRole("link", { name: "メールを作成する" })).toHaveAttribute("href", "mailto:taro@example.com");
	await expect(page.getByText(/保存期間が過ぎたため/)).toBeVisible();
	await inspect(page, info.project.name, "ops");
	await card.getByRole("button", { name: "返信済みとして記録する" }).click();
	await expect.poll(() => sent).toEqual([{ hasReplied: true }]);
	await card.getByRole("combobox", { name: "対応の状況" }).selectOption({ label: "導入決定" });
	await card.getByRole("textbox", { name: /運営用メモ/ }).fill("条件を案内した");
	await card.getByRole("button", { name: "保存する" }).click();
	await expect.poll(() => sent.at(-1)).toEqual({ status: "won", operatorNote: "条件を案内した" });
	await page
		.getByRole("radio", { name: "迷惑" })
		.or(page.getByRole("button", { name: "迷惑" }))
		.first()
		.click();
	await expect(page.getByText("迷惑と判定した申込みはありません")).toBeVisible();
});

test("申込みを取得できないときは、再読み込みを案内する", async ({ page, guard }, info) => {
	guard.allow(NETWORK_NOISE);
	await openLeads(page, [], true);
	await expect(page.getByRole("button", { name: /再/ }).first()).toBeVisible({ timeout: 20_000 });
	await inspect(page, info.project.name, "ops-error");
});
