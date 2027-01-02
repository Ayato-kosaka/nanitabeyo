import type { Page } from "@playwright/test";
import { expectAccessible, expectTidy } from "../support/checks";
import type { OrgKind } from "../support/org";
import { type AccountStatus, detailOf, NEXT, openPay, openPayments, PAY_TOKEN, payPageOf } from "../support/payments";
import { STORE_ID } from "../support/store";
import { expect, NETWORK_NOISE, test } from "../support/test";

/** 決済の規則・お客様の決済・受取口座・客のカードの画面。状態ごとに開いて、はみ出し・押す大きさ・読み上げを見る */
const isShooting = !!process.env.SHOTS;
const rulesPath = `/app/${STORE_ID}/settings/payments`;
const payPath = `/pay/${PAY_TOKEN}?next=${NEXT}`;
const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name }).first().click();
async function inspect(page: Page, project: string, shot: string) {
	await page.evaluate(() => document.fonts.ready);
	if (isShooting) {
		await page.screenshot({ path: `shots/pay-${shot}/${project}.png`, animations: "disabled", fullPage: true });
	}
	await expectTidy(page);
	await expectAccessible(page);
}

type State = OrgKind | "error" | "offline" | "forbidden";
const STORE_SCREENS: readonly { name: string; path: string; see: Partial<Record<State, string | RegExp>> }[] = [
	{
		name: "rules",
		path: rulesPath,
		see: {
			many: "席のみの予約",
			one: "コース予約",
			empty: "決済・キャンセル規定はありません",
			error: "表示できませんでした",
			offline: "インターネットに接続されていません",
			forbidden: /権限/,
		},
	},
	{
		name: "money",
		path: `${rulesPath}?tab=money`,
		see: {
			many: "Maximiliana von Habsburg-Lothringen",
			one: "鳴海 遥斗",
			empty: "要対応の決済はありません",
			error: "表示できませんでした",
		},
	},
];
for (const screen of STORE_SCREENS) {
	for (const [key, text] of Object.entries(screen.see)) {
		const state = key as State;
		for (const theme of state === "many" ? (["light", "dark"] as const) : (["light"] as const)) {
			test(`${screen.name} / ${state} / ${theme}`, async ({ page, context, guard }, info) => {
				if (["error", "offline", "forbidden"].includes(state)) guard.allow(NETWORK_NOISE);
				await openPayments(page, {
					kind: state === "one" || state === "empty" ? state : "many",
					permissions: state === "forbidden" ? ["reservation:read"] : undefined,
					isBroken: state === "error",
					theme,
				});
				await page.goto(screen.path);
				if (state === "offline") {
					await expect(page.getByText(screen.see.many!).filter({ visible: true }).first()).toBeVisible();
					// 差し替えた返事は切断中でも届いてしまうので、通信そのものも失敗させる
					await page.route("**/v1/**", (route) => route.abort("internetdisconnected"));
					await context.setOffline(true);
				}
				// 表は、狭い画面では隠れて、同じ内容が 1 件ずつの並びで出る
				await expect(page.getByText(text).filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 });
				if (screen.name === "money" && state === "many") {
					await expect(
						page
							.getByText(/12月22日.*25:30/)
							.filter({ visible: true })
							.first(),
					).toBeVisible();
				}
				await inspect(page, info.project.name, `${screen.name}-${state}${theme === "dark" ? "-dark" : ""}`);
			});
		}
	}
}

test("規則を作る: ひな形から始め、平均客単価を入れて公開する", async ({ page }, info) => {
	const { sent } = await openPayments(page, { kind: "empty" });
	await page.goto(rulesPath);
	await press(page, "席のみの予約の規則を作成する");
	await inspect(page, info.project.name, "rules-sheet");
	await press(page, "公開する");
	await expect(page.getByText(/平均客単価を入力してください/).first()).toBeVisible();
	await inspect(page, info.project.name, "rules-sheet-problem");
	await page.getByLabel(/^平均客単価/).fill("5000");
	await page.getByLabel(/^金額の根拠/).fill("直近の平均的な売上をもとに算出");
	await expect(page.getByText(/50%/).first()).toBeVisible();
	await press(page, "公開する");
	await expect(page.getByText("規則を公開しました")).toBeVisible();
	expect(sent.at(-1)).toMatchObject({
		method: "POST",
		body: { averageSpendMinor: 5000, noShowRateBp: 5000, autoChargeAfterHours: null },
	});
});

test("無断キャンセルを請求する: 金額を確かめてから請求し、結果が出る", async ({ page }, info) => {
	const { sent } = await openPayments(page);
	await page.goto(`${rulesPath}?tab=money`);
	await press(page, /鳴海 遥斗/);
	await expect(page.getByText("キャンセル料の請求の要否を判断してください")).toBeVisible();
	await inspect(page, info.project.name, "money-decide");
	await press(page, /12,000.*を請求する/);
	await expect(page.getByText(/請求しますか/)).toBeVisible();
	await inspect(page, info.project.name, "money-confirm");
	await page
		.getByRole("alertdialog")
		.or(page.getByRole("dialog").last())
		.getByRole("button", { name: /請求する/ })
		.last()
		.click();
	await expect(page.getByText(/キャンセル料 .*12,000.*を受領しました/)).toBeVisible();
	expect(sent.at(-1)!.body).toMatchObject({ action: "charge", amountMinor: 12_000 });
	await inspect(page, info.project.name, "money-charged");
});

test("異議申し立てと、支払い待ちのリンク", async ({ page }, info) => {
	const detail = detailOf();
	await openPayments(page, {
		detail: {
			...detail,
			isDisputed: true,
			feePayment: {
				...detail.main!,
				purpose: "cancellation_fee",
				status: "requires_action",
				amountMinor: 12_000,
				failureCode: "authentication_required",
			},
			disputes: [
				{
					id: "dp_practice",
					amountMinor: 12_000,
					status: "needs_response",
					reason: "fraudulent",
					evidenceDueMs: Date.parse("2027-01-04T18:00:00+09:00"),
				},
			],
			actions: {
				charge: null,
				waive: true,
				refund: null,
				link: { url: `http://localhost/pay/${PAY_TOKEN}`, expiresMs: Date.parse("2027-01-10T18:00:00+09:00") },
			},
		},
	});
	await page.goto(`${rulesPath}?tab=money`);
	await press(page, /鳴海 遥斗/);
	await expect(page.getByText("カード会社から、請求への異議申し立てがありました")).toBeVisible();
	await inspect(page, info.project.name, "money-dispute");
});

test("払い直した後に前の支払いの返金が断られたら、前の支払いを選んで返金できる", async ({ page }, info) => {
	const detail = detailOf();
	const paid = {
		...detail.main!,
		purpose: "reservation_prepay",
		status: "succeeded",
		amountMinor: 12_000,
		capturedMinor: 12_000,
	} as const;
	const former = { ...paid, id: "00000000-0000-4000-8000-000000000903" };
	const { sent } = await openPayments(page, {
		detail: {
			...detail,
			paymentStatus: "captured",
			fee: null,
			main: paid,
			unreturned: [former],
			refunds: [
				{
					id: "00000000-0000-4000-8000-000000000904",
					paymentId: former.id,
					amountMinor: 12_000,
					status: "failed",
					reason: "store_cancelled",
					isUnreturned: true,
					createdMs: paid.createdMs,
				},
			],
			actions: { charge: null, waive: false, refund: { maxMinor: 12_000 }, link: null },
		},
	});
	await page.goto(`${rulesPath}?tab=money`);
	await press(page, /鳴海 遥斗/);
	await expect(page.getByText("返金できなかった額")).toBeVisible();
	await expect(page.getByText(/12,000.*が、お客様に返金されていません/)).toBeVisible();
	await inspect(page, info.project.name, "money-unreturned");
	await page.getByRole("button", { name: "返金する", exact: true }).first().click();
	await page.getByRole("button", { name: /12,000.*を返金する/ }).click();
	await expect.poll(() => sent.at(-1)?.path).toContain(`/payments/${former.id}/refunds`);
});

const ACCOUNTS: readonly { status: AccountStatus; see: string }[] = [
	{ status: "none", see: "未開設" },
	{ status: "pending", see: "入力中" },
	{ status: "in_review", see: "審査中" },
	{ status: "active", see: "カード決済を利用できます" },
	{ status: "restricted", see: "新しいカード決済を停止しています" },
	{ status: "disconnected", see: "決済会社との接続が解除されています" },
];
for (const { status, see } of ACCOUNTS) {
	test(`受取口座 / ${status}`, async ({ page }, info) => {
		await openPayments(page, { account: status });
		await page.goto("/app/org/payouts");
		await expect(page.getByRole("heading", { name: see })).toBeVisible();
		await inspect(page, info.project.name, `account-${status}`);
	});
}
for (const state of ["live", "dark", "error", "forbidden", "read-only"] as const) {
	test(`受取口座 / ${state}`, async ({ page, guard }, info) => {
		if (state === "error" || state === "forbidden") guard.allow(NETWORK_NOISE);
		await openPayments(page, {
			account: state === "read-only" ? "pending" : "active",
			isLive: state === "live",
			isBroken: state === "error",
			theme: state === "dark" ? "dark" : undefined,
			permissions: state === "forbidden" ? [] : state === "read-only" ? ["payout:read"] : undefined,
		});
		await page.goto("/app/org/payouts");
		const see = {
			live: "入金日と金額を確認する",
			dark: "カード決済を利用できます",
			error: "表示できませんでした",
			forbidden: /権限/,
			"read-only": "口座の開設と設定の変更は、オーナーのみ行えます。",
		}[state];
		await expect(page.getByText(see).first()).toBeVisible({ timeout: 20_000 });
		if (state === "live") await expect(page.getByText("お試し")).toHaveCount(0);
		await inspect(page, info.project.name, `account-${state}`);
	});
}
test("受取口座を開き、入金のタイミングと利用する店を変える", async ({ page }, info) => {
	const { sent } = await openPayments(page, { account: "none" });
	await page.goto("/app/org/payouts");
	await press(page, "受取口座を開設する");
	await expect(page.getByText(/決済会社の画面から戻りました/)).toBeVisible();
	await page.getByRole("radio", { name: "利用可" }).click();
	await expect(page.getByRole("heading", { name: "カード決済を利用できます" })).toBeVisible();
	await expect(page.getByText(/入金のタイミングが未設定です/)).toBeVisible();
	await inspect(page, info.project.name, "account-unscheduled");
	await press(page, "入金のタイミングを設定する");
	await page.getByText("毎月", { exact: true }).click();
	await inspect(page, info.project.name, "account-schedule");
	await press(page, "保存する");
	await expect(page.getByText("入金のタイミングを変更しました")).toBeVisible();
	await press(page, /この口座を利用する店/);
	await page.getByRole("checkbox", { name: "灯り 梅田" }).click();
	await inspect(page, info.project.name, "account-stores");
	await press(page, "保存する");
	await expect(page.getByText("利用する店舗を変更しました")).toBeVisible();
	expect(sent.map(({ method }) => method)).toEqual(["POST", "POST", "PATCH", "PUT"]);
	expect(sent.at(-1)!.body).toEqual({ storeIds: [STORE_ID] });
});

test("客: 同意してからカードを登録し、予約の確認へ進む", async ({ page, guard }, info) => {
	const { sent, pay } = await openPay(page, payPageOf());
	await page.goto(payPath);
	await expect(page.getByRole("heading", { name: "カードを登録して予約を確定" })).toBeVisible();
	await expect(page.getByText("12月28日（月） 19:30", { exact: true })).toBeVisible();
	await expect(page.getByRole("checkbox")).not.toBeChecked();
	await expect(page.getByRole("button", { name: /予約を確定する/ })).toHaveCount(0);
	await inspect(page, info.project.name, "guest-open");
	expect(sent).toEqual([]);

	await page.getByRole("checkbox").click();
	await expect(page.getByRole("radio", { name: "承認されるカード", exact: true })).toBeVisible();
	await inspect(page, info.project.name, "guest-card");
	expect(sent[0]).toMatchObject({ body: { isAgreed: true, locale: "ja" } });

	// 断られたら、理由を見せて入れ直せる
	pay.afterCard = payPageOf({ problem: "declined" });
	await page.getByText("拒否されるカード", { exact: true }).click();
	await press(page, /予約を確定する/);
	await expect(page.getByText("このカードはご利用いただけませんでした")).toBeVisible();
	await inspect(page, info.project.name, "guest-declined");

	await page.getByText("毎回本人確認が必要なカード").click();
	await press(page, /予約を確定する/);
	await expect(page.getByRole("dialog", { name: "本人確認（お試し）" })).toBeVisible();
	await inspect(page, info.project.name, "guest-identity");
	guard.allow(NETWORK_NOISE);
	const { reservation } = payPageOf();
	pay.afterCard = payPageOf({ state: "done", reservation: { ...reservation, status: "confirmed" } });
	await press(page, "認証する");
	await page.waitForURL(`**${NEXT}`);
	expect(sent.at(-1)!.body).toEqual({ card: "authentication_always", isAuthenticationRefused: false });
});

const { reservation } = payPageOf();
const GUEST: readonly { name: string; page: ReturnType<typeof payPageOf>; see: string | RegExp }[] = [
	{ name: "prepay", page: payPageOf({ kind: "prepay" }), see: "お支払いをして予約を確定" },
	{
		name: "request",
		page: payPageOf({ kind: "prepay", isRequest: true }),
		see: "お支払い方法を入力して予約を申し込む",
	},
	{
		name: "fee",
		page: payPageOf({
			purpose: "fee",
			dueNowMinor: 12_000,
			expiresMs: Date.parse("2027-01-10T18:00:00+09:00"),
			reservation: { ...reservation, status: "no_show" },
		}),
		see: "キャンセル料のお支払い",
	},
	{ name: "processing", page: payPageOf({ state: "processing" }), see: "カード会社に確認しています" },
	{ name: "expired", page: payPageOf({ state: "expired" }), see: "お席の確保期限が過ぎました" },
	{ name: "closed", page: payPageOf({ state: "closed" }), see: "お手続きは不要です" },
	{
		name: "fee-done",
		page: payPageOf({ purpose: "fee", state: "done", dueNowMinor: 12_000 }),
		see: "お支払いが完了しました",
	},
];
for (const { name, page: data, see } of GUEST) {
	test(`客 / ${name}`, async ({ page }, info) => {
		await openPay(page, data);
		await page.goto(payPath);
		await expect(page.getByRole("heading", { name: see })).toBeVisible({ timeout: 20_000 });
		if (name === "fee") await expect(page.getByText(/今は請求されません/)).toHaveCount(0);
		await inspect(page, info.project.name, `guest-${name}`);
	});
}
test("客 / リンクが違う・サーバーの不調・通信の切断", async ({ page, guard, context }, info) => {
	guard.allow(NETWORK_NOISE);
	const { pay } = await openPay(page, "missing");
	await page.goto(payPath);
	await expect(page.getByRole("alert")).toBeVisible();
	await inspect(page, info.project.name, "guest-missing");
	pay.page = "error";
	await page.reload();
	await expect(page.getByRole("alert")).toBeVisible({ timeout: 20_000 });
	pay.page = payPageOf();
	await page.reload();
	await expect(page.getByRole("checkbox")).toBeVisible();
	pay.isCut = true;
	await page.getByRole("checkbox").click();
	// 端末は接続中なのに届かない。決済会社の不調とは案内しない
	await expect(page.getByText(/通信状況を確認して/)).toBeVisible();
	await context.setOffline(true);
	await press(page, "再度確認する");
	await expect(page.getByText(/インターネットに接続されていません/)).toBeVisible();
	await inspect(page, info.project.name, "guest-offline");
	await context.setOffline(false);
	pay.isCut = false;
	await press(page, "再度確認する");
	await expect(page.getByRole("radio", { name: "承認されるカード", exact: true })).toBeVisible();
});
test("客 / 決済会社から戻ったら、URL の値を消して聞き直す", async ({ page }) => {
	const { sent, pay } = await openPay(page, payPageOf({ purpose: "fee", dueNowMinor: 12_000 }));
	pay.afterSync = payPageOf({ purpose: "fee", state: "done", dueNowMinor: 12_000 });
	await page.goto(
		`/pay/${PAY_TOKEN}?payment_intent=pi_1&payment_intent_client_secret=secret&redirect_status=succeeded`,
	);
	await expect(page.getByRole("heading", { name: "お支払いが完了しました" })).toBeVisible();
	expect(page.url()).not.toContain("secret");
	expect(sent.map(({ path }) => path.split("/").at(-1))).toEqual(["sync"]);
});
for (const [locale, see] of [
	["en-US", "Add a card to confirm your reservation"],
	["zh-TW", "登記信用卡以確認訂位"],
	["zh-CN", "登记银行卡以确认预订"],
	["ko-KR", "카드를 등록하고 예약 확정하기"],
] as const) {
	test.describe(`客 / ${locale}`, () => {
		test.use({ locale });
		test("はみ出さない", async ({ page }, info) => {
			await openPay(page, payPageOf({ locale }));
			await page.goto(payPath);
			await expect(page.getByRole("heading", { name: see })).toBeVisible();
			await inspect(page, info.project.name, `guest-${locale}`);
		});
	});
}
