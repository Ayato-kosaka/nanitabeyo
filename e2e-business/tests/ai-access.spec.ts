import type { Page } from "@playwright/test";
import type { AiAccessRequest, AiAnswerInput } from "@shared/contracts/aiAccess";
import { AI_REQUEST_ID, aiRequest, unknownAiRequest } from "../support/aiAccess";
import { expectAccessible, expectTidy } from "../support/checks";
import { openStore } from "../support/store";
import { expect, NETWORK_NOISE, test } from "../support/test";

/** #2281 AI サービスからの接続に答える画面と、接続の解除。サーバーの側は api の mcp-oauth.int-spec.ts で確かめている */
const consentPath = `/app/ai-connect?request=${AI_REQUEST_ID}`;
const requestUrl = `**/v1/business/me/ai-requests/${AI_REQUEST_ID}`;

async function openConsent(page: Page, request: AiAccessRequest | null, theme?: "light" | "dark") {
	await openStore(page, { theme });
	const answers: AiAnswerInput[] = [];
	await page.route(requestUrl, (route) =>
		request
			? route.fulfill({ json: { success: true, data: request } })
			: route.fulfill({
					status: 404,
					json: { success: false, data: null, code: "AI_REQUEST_NOT_FOUND", errorCode: "AI_REQUEST_NOT_FOUND" },
				}),
	);
	await page.route(`${requestUrl}/answer`, async (route) => {
		answers.push(route.request().postDataJSON() as AiAnswerInput);
		await route.fulfill({ json: { success: true, data: { redirectTo: "https://claude.ai/callback?code=nbc_test" } } });
	});
	await page.route("https://claude.ai/**", (route) =>
		route.fulfill({
			contentType: "text/html; charset=utf-8",
			body: "<title>AI サービス</title><main>接続しました</main>",
		}),
	);
	await page.goto(consentPath);
	return answers;
}
/** 接続の後に AI サービスの画面へ移動するのは、正しい動き */
const RETURNING = /よそへの通信: https:\/\/claude\.ai/;
const allow = (page: Page) => page.getByRole("button", { name: "許可する", exact: true });

for (const [name, request, text, theme] of [
	["ai-consent", aiRequest(), "「Claude」の接続を許可しますか", "light"],
	["ai-consent-dark", aiRequest(), "「Claude」の接続を許可しますか", "dark"],
	["ai-consent-unknown", unknownAiRequest, "当社が提供元を確認していないサービスです", "light"],
	["ai-consent-no-store", aiRequest({ stores: [] }), "接続できる店舗がありません", "light"],
	["ai-consent-gone", null, "接続の要求が見つかりません", "light"],
] as const) {
	test(`接続の許可 / ${name}`, async ({ page, guard }, info) => {
		if (!request) guard.allow(NETWORK_NOISE);
		await openConsent(page, request, theme);
		await expect(page.getByText(text).first()).toBeVisible();
		await page.evaluate(() => document.fonts.ready);
		if (process.env.SHOTS) {
			await page.screenshot({
				path: `shots/${name}/${info.project.name}.png`,
				animations: "disabled",
				fullPage: true,
			});
		}
		await expectTidy(page);
		await expectAccessible(page);
	});
}

test("許可した店舗と操作だけを送信し、AI サービスの画面へ戻る。連絡先の閲覧は最初は選択されていない", async ({
	page,
	guard,
}) => {
	guard.allow(RETURNING);
	const answers = await openConsent(page, aiRequest());
	await expect(allow(page)).toBeDisabled();
	await expect(page.getByRole("checkbox", { name: "お客様の連絡先・アレルギー・メモの閲覧" })).not.toBeChecked();
	await page.getByRole("checkbox", { name: "灯り 下北沢店" }).click();
	// 1 回の接続で扱えるのは、同じ会社の店舗だけ
	await expect(page.getByRole("checkbox", { name: "港のごはん 横浜店" })).toBeDisabled();
	await allow(page).click();
	await expect(page.getByText("接続しました")).toBeVisible();
	expect(answers).toEqual([
		{
			accept: true,
			storeIds: ["00000000-0000-4000-8000-000000000c02"],
			scopes: ["reservations:read", "reservations:write"],
		},
	]);
});

test("許可しない場合も、その回答を送信して AI サービスの画面へ戻る", async ({ page, guard }) => {
	guard.allow(RETURNING);
	const answers = await openConsent(page, unknownAiRequest);
	await page.getByRole("button", { name: "許可しない" }).click();
	await expect(page.getByText("接続しました")).toBeVisible();
	expect(answers).toEqual([{ accept: false }]);
});

test("設定の画面で、接続中の AI サービスを確認して解除する", async ({ page }) => {
	const store = await openStore(page);
	const removed: string[] = [];
	await page.route("**/ai-connections/*", (route) => {
		removed.push(`${route.request().method()} ${new URL(route.request().url()).pathname.split("/").at(-1)}`);
		return route.fulfill({ json: { success: true, data: null } });
	});
	await page.goto(`${store.root}/settings/ai`);
	await expect(page.getByText("https://api.example.com/mcp/business")).toBeVisible();
	await page.getByRole("button", { name: "接続を解除: ChatGPT" }).click();
	const dialog = page.getByRole("alertdialog");
	await expect(dialog).toContainText("ほかの 2 店舗でも、利用できなくなります");
	await dialog.getByRole("button", { name: "接続を解除" }).click();
	await expect(page.getByText("接続を解除しました")).toBeVisible();
	expect(removed).toEqual(["DELETE 00000000-0000-4000-8000-000000000a02"]);
});
