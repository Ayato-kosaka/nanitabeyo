import type { Page } from "@playwright/test";
import {
	BILLING_PATH,
	contract,
	dueOf,
	INVOICE_ID,
	invoiceOf,
	manyStores,
	openBilling,
	openOpsBilling,
	overviewOf,
	VISIT_ID,
} from "../support/billing";
import { expectAccessible, expectTidy } from "../support/checks";
import { LONG_STORE } from "../support/payments";
import { STORE_ID } from "../support/store";
import { expect, NETWORK_NOISE, test } from "../support/test";

/** 契約と請求（会社の画面）と、運営の利用料の画面 */
const isShooting = !!process.env.SHOTS;
const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name }).first().click();
async function inspect(page: Page, project: string, shot: string) {
	await page.evaluate(() => document.fonts.ready);
	if (isShooting) {
		await page.screenshot({ path: `shots/billing-${shot}/${project}.png`, animations: "disabled", fullPage: true });
	}
	await expectTidy(page);
	await expectAccessible(page);
}

for (const theme of ["light", "dark"] as const) {
	test(`契約と請求 / 1 店舗 / ${theme}`, async ({ page }, info) => {
		await openBilling(page, { theme });
		await page.goto(BILLING_PATH);
		await expect(page.getByRole("heading", { name: "次回の請求（見込み）" })).toBeVisible();
		await expect(page.getByText("797").first()).toBeVisible();
		await expect(page.getByText(/2027年1月分の請求です。.*1月5日.*に確定/)).toBeVisible();
		// 率は切り捨てる。79.9% を 80% と見せない
		await expect(page.getByText("現在 79%（80% 以上で適用）")).toBeVisible();
		await expect(page.getByRole("link", { name: "設定画面を開く" })).toHaveAttribute(
			"href",
			`/app/${STORE_ID}/settings/pos`,
		);
		await expect(page.getByText("あと 1 組で上限に達します。")).toBeVisible();
		await inspect(page, info.project.name, `one${theme === "dark" ? "-dark" : ""}`);
	});
}

test("契約と請求 / 複数店舗: 一覧から 1 店舗の割引と来店を開く", async ({ page }, info) => {
	await openBilling(page, { overview: overviewOf({ stores: manyStores() }) });
	await page.goto(BILLING_PATH);
	await expect(page.getByText("店舗情報の掲載割引: 適用中（あと 12 日）")).toBeVisible();
	// 店舗が多い会社では、明細を閉じておく
	await expect(page.getByRole("cell", { name: "予約台帳" })).toHaveCount(0);
	await inspect(page, info.project.name, "many");
	await press(page, "店舗ごとの明細を表示する");
	await expect(page.getByRole("cell", { name: "予約台帳" })).toHaveCount(3);
	await press(page, /灯り 梅田/);
	const sheet = page.getByRole("dialog", { name: "灯り 梅田" });
	await expect(sheet.getByText(/12 日以内に改善されない場合/)).toBeVisible();
	await expect(sheet.getByText("2027年2月1日に解約")).toBeVisible();
	await inspect(page, info.project.name, "store-sheet");
	await sheet.getByRole("button", { name: "来店ごとの内訳を表示する" }).click();
	await expect(page.getByText("同じお客様の来店が、所定の日数以内に還元済み")).toBeVisible();
	await inspect(page, info.project.name, "visits");
});

const STATES = {
	empty: "契約中の店舗はありません",
	error: "表示できませんでした",
	offline: "インターネットに接続されていません",
	forbidden: /権限/,
	"read-only": "お支払い方法と請求書の宛名の変更は、オーナーのみ行えます。",
	hold: "請求の内容を運営で確認しています。確認が終わるまで、請求は確定しません。",
	free: "現時点の見込みは 0円です。0円の月は請求しません。",
} as const;
for (const [state, see] of Object.entries(STATES)) {
	test(`契約と請求 / ${state}`, async ({ page, context, guard }, info) => {
		if (["error", "forbidden", "offline"].includes(state)) guard.allow(NETWORK_NOISE);
		const usual = overviewOf();
		await openBilling(page, {
			isBroken: state === "error",
			isInvoicesEmpty: state === "empty",
			permissions: state === "forbidden" ? [] : state === "read-only" ? ["billing:read"] : undefined,
			overview:
				state === "empty"
					? overviewOf({
							stores: [{ storeId: STORE_ID, name: LONG_STORE, contract: null }],
							payment: { method: "card", brand: null, last4: null },
						})
					: state === "hold"
						? overviewOf({ next: null, isOnHold: true })
						: state === "free"
							? {
									...usual,
									next: { ...usual.next!, stores: [], taxes: [], subtotalMinor: 0, taxMinor: 0, totalMinor: 0 },
								}
							: usual,
		});
		await page.goto(BILLING_PATH);
		if (state === "offline") {
			await expect(page.getByRole("heading", { name: "請求書" })).toBeVisible();
			await page.route("**/v1/**", (route) => route.abort("internetdisconnected"));
			await context.setOffline(true);
		}
		await expect(page.getByText(see).first()).toBeVisible({ timeout: 20_000 });
		await inspect(page, info.project.name, state);
	});
}

test("未払い: 理由と期限を示し、カードを変更すると帯が消える", async ({ page }, info) => {
	const paid = overviewOf();
	const { sent } = await openBilling(page, {
		overview: overviewOf({ due: dueOf() }),
		afterCard: {
			result: { isSaved: true, problem: null, card: { brand: "visa", last4: "0003" } },
			overview: paid,
		},
	});
	await page.goto(BILLING_PATH);
	await expect(page.getByText("お支払いが完了していません")).toBeVisible();
	await expect(page.getByText("予約台帳の閲覧と受付済みの予約には影響しません。")).toBeVisible();
	await inspect(page, info.project.name, "due");
	await press(page, "再度支払う");
	await expect(page.getByText("お支払いを完了できませんでした。カードを確認してください。").first()).toBeVisible();
	await press(page, "カードを変更する");
	await expect(page.getByRole("dialog", { name: "お支払い用のカードを登録" })).toBeVisible();
	await inspect(page, info.project.name, "card");
	await press(page, "このカードを登録する");
	await expect(page.getByText("カードを登録しました").first()).toBeVisible();
	await expect(page.getByText("お支払いが完了していません")).toHaveCount(0);
	expect(sent.map(({ path }) => path)).toEqual([`/invoices/${INVOICE_ID}/pay`, "/card-setup", "/card-setup/test-card"]);
	expect(sent.at(-1)!.body).toEqual({ setupId: "seti_mock_1", card: "success", isAuthenticationRefused: false });
});

test("カードの登録を断られたら、同じ画面に理由を出す。登録が無ければ «再度支払う» を出さない", async ({
	page,
}, info) => {
	await openBilling(page, {
		overview: overviewOf({
			due: dueOf({ problem: "no_card", isOverdue: true, payBy: "2026-12-19" }),
			payment: { method: "card", brand: null, last4: null },
			stores: [{ storeId: STORE_ID, name: LONG_STORE, contract: contract({ status: "past_due" }) }],
		}),
		afterCard: { result: { isSaved: false, problem: "declined", card: null } },
	});
	await page.goto(BILLING_PATH);
	await expect(page.getByText(/お支払い期限の.*を過ぎています/)).toBeVisible();
	await expect(page.getByRole("button", { name: "再度支払う" })).toHaveCount(0);
	await expect(page.getByText(/お支払いにはカードの登録が必要です/)).toBeVisible();
	await inspect(page, info.project.name, "overdue");
	await press(page, "カードを登録する");
	await press(page, "このカードを登録する");
	await expect(page.getByRole("dialog").getByRole("alert")).toContainText("このカードはご利用いただけませんでした");
	await inspect(page, info.project.name, "card-declined");
});

test("請求書の宛名を変更する", async ({ page }) => {
	const { sent } = await openBilling(page);
	await page.goto(BILLING_PATH);
	await press(page, /請求書の宛名/);
	await page.getByRole("textbox", { name: /請求書の宛名/ }).fill("灯り商店 経理部");
	await press(page, "保存する");
	await expect(page.getByText("請求書の宛名を変更しました")).toBeVisible();
	await expect(page.getByText("灯り商店 経理部")).toBeVisible();
	expect(sent.at(-1)!.body).toEqual({ name: "灯り商店 経理部", email: null, ccEmails: [] });
});

test("請求書: 適格請求書に必要な記載がそろい、印刷では画面の部品が消える", async ({ page }, info) => {
	await openBilling(page);
	await page.goto(BILLING_PATH);
	await page.getByRole("link", { name: /2026年12月分/ }).click();
	const invoice = page.getByRole("article");
	for (const text of [
		"株式会社灯り商店フードサービスホールディングス 経理部 御中",
		"発行者（試験用）",
		"T0000000000000",
		"PRACTICE-0001",
		"2026年12月1日 〜 2026年12月31日",
		"消費税（10%対象 725円）",
		"電話の応対",
	]) {
		await expect(invoice.getByText(text, { exact: false }).first()).toBeVisible();
	}
	await inspect(page, info.project.name, "invoice");
	await page.emulateMedia({ media: "print" });
	await expect(page.getByRole("button", { name: "印刷・PDF で保存する" })).toBeHidden();
	await expect(page.getByRole("link", { name: "メンバー" })).toBeHidden();
	await expect(page.getByRole("heading", { level: 1 })).toBeHidden();
	await expect(invoice).toBeVisible();
	if (isShooting) {
		await page.screenshot({ path: `shots/billing-print/${info.project.name}.png`, fullPage: true });
	}
});

test("登録番号の無い請求書は、適格請求書として使えないことを示す", async ({ page }, info) => {
	const usual = invoiceOf();
	await openBilling(page, {
		invoice: { ...usual, issuer: { ...usual.issuer, registrationNumber: null }, status: "unpaid", paidMs: null },
	});
	await page.goto(`${BILLING_PATH}?invoice=${INVOICE_ID}`);
	await expect(page.getByText(/適格請求書（インボイス）として利用できません/)).toBeVisible();
	await inspect(page, info.project.name, "invoice-unregistered");
});

test("運営: 保留中の還元を判定し、完了していない請求を確認する", async ({ page }, info) => {
	const { sent } = await openOpsBilling(page);
	await page.goto("/ops/billing");
	await expect(page.getByText(/単価が設定されていない従量項目があります/)).toBeVisible();
	await expect(page.getByText(/確定から 17 日が経過しました/)).toBeVisible();
	await inspect(page, info.project.name, "ops");
	await press(page, "対象外にする");
	await page.getByRole("alertdialog").getByRole("button", { name: "対象外にする" }).click();
	await expect(page.getByText("保留中の還元はありません")).toBeVisible();
	expect(sent.at(-1)).toMatchObject({
		path: `/v1/admin/billing/visits/${VISIT_ID}/decision`,
		body: { isApproved: false },
	});
});

test("運営: 契約の変更と、請求額の調整", async ({ page }, info) => {
	const { sent } = await openOpsBilling(page);
	await page.goto("/ops/billing");
	await page
		.getByRole("radio", { name: "店舗の契約" })
		.or(page.getByRole("button", { name: "店舗の契約" }))
		.click();
	await expect(page.getByText("灯り 仙台")).toBeVisible();
	await inspect(page, info.project.name, "ops-contracts");
	await press(page, new RegExp(LONG_STORE));
	const sheet = page.getByRole("dialog", { name: LONG_STORE });
	await sheet.getByLabel(/^解約日/).fill("2027-03-01");
	await inspect(page, info.project.name, "ops-contract");
	await sheet.getByRole("button", { name: "保存する" }).click();
	await expect
		.poll(() => sent.at(-1))
		.toMatchObject({
			method: "PUT",
			body: { enabledItems: ["voice"], cancelOn: "2027-03-01", lockNo: 3 },
		});
	await sheet.getByRole("button", { name: "調整を追加する" }).click();
	await expect(sheet.getByText("0 以外の整数で入力してください。")).toBeVisible();
	await sheet.getByLabel(/減額する金額/).fill("−３００");
	await sheet.getByLabel(/調整の理由/).fill("前月分の訂正");
	await sheet.getByRole("button", { name: "調整を追加する" }).click();
	await expect
		.poll(() => sent.at(-1))
		.toMatchObject({ method: "POST", body: { amountMinor: -300, reason: "前月分の訂正" } });
});

for (const state of ["empty", "error"] as const) {
	test(`運営 / ${state}`, async ({ page, guard }, info) => {
		if (state === "error") guard.allow(NETWORK_NOISE);
		await openOpsBilling(page, { isEmpty: state === "empty", isBroken: state === "error" });
		await page.goto("/ops/billing");
		const see = state === "empty" ? "対応が必要な請求はありません" : "表示できませんでした";
		await expect(page.getByText(see)).toBeVisible({ timeout: 20_000 });
		await inspect(page, info.project.name, `ops-${state}`);
	});
}
