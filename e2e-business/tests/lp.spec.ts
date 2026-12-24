import type { Page, Route } from "@playwright/test";
import { createLeadInput, type LeadView } from "@shared/contracts/leads";
import { expectAccessible, expectTidy } from "../support/checks";
import { openStore } from "../support/store";
import { expect, NETWORK_NOISE, test } from "../support/test";

/** 店舗向けサイト（紹介・見本の台帳・申込みフォーム）と、運営の「導入の申込み」 */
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
	["features", "/features"],
	["flow", "/flow"],
	["pricing", "/pricing"],
	["privacy", "/privacy"],
	["terms", "/terms"],
] as const) {
	test(`店舗向けサイト / ${name}`, async ({ page }, info) => {
		await page.goto(path);
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
		await inspect(page, info.project.name, name);
	});
}

test("料金は、公開するまで金額も入口も出さない", async ({ page }) => {
	await page.goto("/");
	await expect(page.getByRole("link", { name: "料金", exact: true })).toHaveCount(0);
	await page.goto("/pricing");
	await expect(page.getByText("料金は準備中です")).toBeVisible();
	await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
	expect(await page.getByRole("main").innerText()).not.toMatch(/[¥￥]|\d円/);
});

test("見本の台帳で、予約を登録すると席割りが変わり、元に戻せる @smoke", async ({ page }, info) => {
	const requests: string[] = [];
	page.on("request", (sent) => new URL(sent.url()).pathname.startsWith("/v1/") && requests.push(sent.url()));
	await page.goto("/");
	await page.getByRole("link", { name: "見本の台帳を操作する" }).first().click();
	await expect(page).toHaveURL(/\/demo$/);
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
	await expect(status).toContainText("席割りを元に戻しました");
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
	await page.getByRole("checkbox", { name: "個人情報の取扱いに同意します。" }).check();
}
const answer = (status: number, body: object) => (route: Route) => route.fulfill({ status, json: body });
const accepted = answer(202, { success: true, data: { accepted: true } });
const send = (page: Page) => page.getByRole("button", { name: "申込みを送信する" });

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
		await expect(page.getByRole("heading", { name: "申込みを受け付けました" })).toBeInViewport();
		await inspect(page, info.project.name, "sent");
		expect(bodies).toHaveLength(1);
		const lead = createLeadInput.parse(bodies[0]);
		expect(lead).toMatchObject({
			storeName: "炉ばた 見本",
			email: "taro@example.com",
			phone: "+81312345678",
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
		await expect(page.getByRole("heading", { name: "申込みを受け付けました" })).toBeVisible();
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
