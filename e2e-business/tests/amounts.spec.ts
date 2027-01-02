import type { Page } from "@playwright/test";
import { openDishes } from "../support/dishes";
import { openStore } from "../support/store";
import { expect, test } from "../support/test";

/**
 * #2378 金額の欄（AmountInput）に小数を入力したまま保存しないこと。料理 1 件の画面と、価格を続けて入力する画面は dishes.spec.ts で確認する。
 * 欄を使う画面ごとに、保存の前の確認（stopAtInvalidAmount）が必要である
 */
type Case = {
	name: string;
	path: string;
	features?: string[];
	/** 金額の欄を表示するまでの操作 */
	open: (page: Page) => Promise<void>;
	field: string | RegExp;
	submit: string | RegExp;
	reason: string;
};
const press = (page: Page, name: string | RegExp) =>
	page.getByRole("button", { name }).filter({ visible: true }).first().click();
const CASES: Case[] = [
	{
		name: "コース",
		path: "/courses",
		open: async (page) => {
			await press(page, "コースを追加する");
			await page.getByRole("textbox", { name: /^コース名/ }).fill("季節のおまかせ");
		},
		field: "価格（税込）",
		submit: /^(保存する|登録する|追加する)$/,
		reason: "価格は 1 円単位で入力してください",
	},
	{
		name: "クーポン",
		path: "/coupons",
		open: async (page) => {
			await press(page, "クーポンを登録する");
			await page.getByText("会計から定額を割引").filter({ visible: true }).first().click();
			await page.getByRole("textbox", { name: /^クーポン名/ }).fill("平日のお会計割引");
		},
		field: /^割引額/,
		submit: /公開する$|^登録する$/,
		reason: "金額は 1 円単位で入力してください",
	},
	{
		name: "投稿の募集の予算",
		path: "/ads/new",
		features: ["ads_trial"],
		open: async (page) => {
			await page.getByRole("textbox", { name: /^募集名/ }).fill("冬の一品");
			await page.getByText("金額を指定").filter({ visible: true }).first().click();
		},
		field: "金額を指定",
		submit: "下書きを保存する",
		reason: "金額は 1 円単位で入力してください",
	},
	{
		name: "まとめて登録する料理",
		path: "/menus/import",
		open: async (page) => {
			await page.getByLabel("貼り付ける内容").fill("【一品料理】\nポテトサラダ 460");
			await press(page, "内容を読み取る");
		},
		field: "ポテトサラダの価格",
		submit: "1品を登録する",
		reason: "価格は 1 円単位で入力してください",
	},
	{
		name: "料理の価格をまとめて変更する操作",
		path: "/menus",
		open: async (page) => {
			const start = page.getByRole("button", { name: "選択する", exact: true });
			await page
				.getByRole("button", { name: /を編集する$/ })
				.first()
				.waitFor();
			if (await start.isVisible()) await start.click();
			await page
				.getByRole("checkbox", { name: /^表示中の \d+品をすべて選択する$/ })
				.filter({ visible: true })
				.click({ force: true });
			await press(page, "価格");
			// 先に入力した金額で変更できる状態から、小数に書き換える
			const amount = page.getByRole("dialog").getByLabel("金額", { exact: true });
			await amount.fill("10");
			await amount.blur();
		},
		field: "金額",
		submit: /の価格を変更する$/,
		reason: "金額は 1 円単位で入力してください",
	},
];
for (const { name, path, features, open, field, submit, reason } of CASES)
	test(`${name}は、小数を入力したまま保存しない`, async ({ page }) => {
		const sent: string[] = [];
		const store = await openStore(page, { features });
		await openDishes(page, 3);
		await page.goto(store.root + path);
		await open(page);
		page.on("request", (request) => {
			if (request.method() !== "GET" && request.url().includes("/v1/business/")) sent.push(request.url());
		});
		const scope = (await page.getByRole("dialog").count()) > 0 ? page.getByRole("dialog") : page.getByRole("main");
		const amount = scope.getByLabel(field, { exact: typeof field === "string" });
		await amount.fill("12.5");
		await page.getByRole("button", { name: submit }).filter({ visible: true }).first().click();
		await expect(amount).toBeFocused();
		await expect(amount).toHaveValue("12.5");
		await expect(amount).toHaveAttribute("aria-invalid", "true");
		// 理由は 1 つだけ示す
		await expect(scope.getByRole("alert")).toHaveText([reason]);
		expect(sent).toEqual([]);
	});
