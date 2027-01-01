import { expect, NETWORK_NOISE, test } from "../support/test";
import { NEWER_EVENT, THREAD_ID } from "../support/company";
import { expectAccessible, expectTidy } from "../support/checks";
import { openOrg, ORG_ID, type OrgKind } from "../support/org";
import { STORE_ID } from "../support/store";
import type { Page } from "@playwright/test";

/** 会社の情報・移譲・解約・SSO・通知・問い合わせ。人と役割は org.spec.ts */
type State = OrgKind | "error" | "offline" | "forbidden";
const store = `/app/${STORE_ID}`;
const BROKEN = "表示できませんでした";
const OFFLINE = "インターネットに接続されていません";
const SCREENS: readonly {
	name: string;
	path: string;
	isOperator?: boolean;
	see: Partial<Record<State, string | RegExp>>;
}[] = [
	{
		name: "org-profile",
		path: "/app/org/profile",
		see: { many: "店舗向け利用規約", one: "店舗向け利用規約", error: BROKEN, offline: OFFLINE, forbidden: /権限/ },
	},
	{
		name: "org-leave",
		path: "/app/org/leave",
		see: {
			many: /今後の予約が 128件あります/,
			one: "解約の手続きへ進む",
			error: BROKEN,
			offline: OFFLINE,
			forbidden: /権限/,
		},
	},
	{
		name: "org-owner",
		path: "/app/org/members",
		see: { many: /オーナーの移譲が進んでいます/, one: /オーナーが 1名のみです/ },
	},
	{
		name: "org-sso",
		path: "/app/org/security",
		see: { many: /お問い合わせ S-7K2M9Q/, one: "example.co.jp、example.com", empty: "設定を相談する" },
	},
	{ name: "closed", path: "/app?all=1", see: { empty: "解約した会社" } },
	{
		name: "my-alerts",
		path: "/app/notifications",
		see: { many: /端末からログインがありました/, empty: "通知はありません", error: BROKEN, offline: OFFLINE },
	},
	{
		name: "help",
		path: "/app/help",
		see: { many: /日報の印刷で/, empty: "お問い合わせの履歴はありません", error: BROKEN, offline: OFFLINE },
	},
	{ name: "help-thread", path: `/app/help?thread=${THREAD_ID}`, see: { many: /プリンターの機種名/ } },
	{ name: "transfer-answer", path: "/app/me", see: { one: "承諾する" } },
	{
		name: "store-alerts",
		path: `${store}/settings/notifications`,
		see: {
			many: "hall@example.com",
			empty: "宛先が登録されていません",
			error: BROKEN,
			offline: OFFLINE,
			forbidden: /権限/,
		},
	},
	{
		name: "ops-support",
		path: "/ops/support",
		isOperator: true,
		see: { many: /日報の印刷で/, empty: "返信が必要なお問い合わせはありません", error: BROKEN },
	},
	{
		name: "ops-thread",
		path: `/ops/support?thread=${THREAD_ID}`,
		isOperator: true,
		see: { many: "会社の状況" },
	},
];
const shown = (page: Page, text: string | RegExp) => page.getByText(text).filter({ visible: true }).first();
/** 横のボタンに幅を取られ、1 文字ずつ縦に並んだ文。はみ出しの検査では見つからない */
const squeezed = () =>
	[...document.querySelectorAll("span, p, h2, h3")]
		.filter((element) => {
			const { width, height } = element.getBoundingClientRect();
			return element.childElementCount === 0 && width > 1 && width < 40 && height > 90;
		})
		.map((element) => element.textContent);
const inspect = async (page: Page, project: string, shot: string) => {
	await page.evaluate(() => document.fonts.ready);
	if (process.env.SHOTS) {
		await page.screenshot({
			path: `shots/${shot.replace("/", `/${project}-`)}.png`,
			animations: "disabled",
			fullPage: true,
		});
	}
	await expectTidy(page);
	expect(await page.evaluate(squeezed), "名称が 1 文字ずつ折り返されている").toEqual([]);
	await expectAccessible(page);
};
const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true }).click();

for (const screen of SCREENS) {
	for (const [key, text] of Object.entries(screen.see)) {
		const state = key as State;
		for (const theme of state === "many" ? (["light", "dark"] as const) : (["light"] as const)) {
			test(`${screen.name} / ${state}${theme === "dark" ? " / 暗い画面" : ""}`, async ({
				page,
				context,
				guard,
			}, info) => {
				if (["error", "offline", "forbidden"].includes(state)) guard.allow(NETWORK_NOISE);
				const isStorePage = screen.path.startsWith(store);
				await openOrg(page, {
					kind: ["one", "empty"].includes(state) ? (state as OrgKind) : "many",
					permissions: state === "forbidden" ? [] : undefined,
					isBroken: state === "error",
					hasStore: isStorePage,
					isOperator: screen.isOperator,
					theme,
				});
				const ledgerArrival = state === "offline" && isStorePage ? page.waitForResponse(/\/snapshot\?/) : null;
				await page.goto(screen.path);
				if (state === "offline") {
					await expect(shown(page, screen.see.many!)).toBeVisible({ timeout: 20_000 });
					// 代用の店舗は切断後も応答する。台帳が後から届くと、画面は «接続中» と判断する。届いてから切断する
					await (await ledgerArrival)?.finished();
					await context.setOffline(true);
				}
				await expect(shown(page, text)).toBeVisible({ timeout: 20_000 });
				await inspect(page, info.project.name, `${screen.name}/${state}${theme === "dark" ? "-dark" : ""}`);
			});
		}
	}
}

test("会社の情報: 形式の誤りを項目の下に出し、直すと保存できる", async ({ page }, info) => {
	const { sent } = await openOrg(page);
	await page.goto("/app/org/profile");
	const invoice = page.getByLabel(/登録番号/);
	await invoice.fill("T123");
	await press(page, "保存する");
	await expect(invoice).toHaveAttribute("aria-invalid", "true");
	await inspect(page, info.project.name, "org-profile/invalid");
	expect(sent).toHaveLength(0);
	await invoice.fill("T9999999999999");
	await press(page, "保存する");
	await expect
		.poll(() => sent.at(-1))
		.toMatchObject({
			method: "PUT",
			path: `/v1/business/organizations/${ORG_ID}/profile`,
			body: { revision: 3, invoiceRegistrationNumber: "T9999999999999" },
		});
});

test("解約: 会社名を入力するまで進めない", async ({ page }, info) => {
	const { sent } = await openOrg(page, { kind: "one" });
	await page.goto("/app/org/leave");
	await press(page, "解約の手続きへ進む");
	const sheet = page.getByRole("dialog");
	const run = sheet.getByRole("button", { name: "解約する", exact: true });
	await expect(run).toBeDisabled();
	await inspect(page, info.project.name, "org-leave/sheet");
	await sheet.getByLabel(/会社名/).fill("灯り商店");
	await sheet.getByRole("combobox", { name: /解約の理由/ }).selectOption({ label: "閉店・廃業" });
	await run.click();
	await expect
		.poll(() => sent.at(-1))
		.toMatchObject({
			path: `/v1/business/organizations/${ORG_ID}/close`,
			body: { confirmName: "灯り商店", reason: "closing_business" },
		});
});

test("データをダウンロードすると、目的を入力したうえで zip が保存される", async ({ page }, info) => {
	const { sent } = await openOrg(page);
	await page.goto("/app/org/leave");
	await press(page, "データをダウンロードする");
	const dialog = page.getByRole("dialog").or(page.getByRole("alertdialog"));
	await dialog.getByLabel(/ダウンロードの目的/).fill("乗り換えのため");
	await inspect(page, info.project.name, "org-leave/export");
	const download = page.waitForEvent("download");
	await dialog.getByRole("button", { name: "ダウンロードする", exact: true }).click();
	expect((await download).suggestedFilename()).toMatch(/^なに食べよ_灯り商店_.*\.zip$/);
	expect(sent.at(-1)?.body).toEqual({ reason: "乗り換えのため" });
});

test("オーナーの移譲を申請する・届いた申請を承諾する", async ({ page }, info) => {
	const { sent } = await openOrg(page, { kind: "one" });
	await page.goto("/app/me");
	await press(page, "承諾する");
	await page.getByRole("alertdialog").getByRole("button", { name: "承諾する", exact: true }).click();
	await expect.poll(() => sent.at(-1)?.path).toMatch(/\/owner-transfers\/[^/]+\/answer$/);
	expect(sent.at(-1)!.body).toEqual({ accept: true });
	await page.goto("/app/org/members");
	await press(page, "オーナーを移譲する");
	await inspect(page, info.project.name, "org-owner/none");
});

test("店舗の設定をコピーする前に、変更される内容を一覧で確認する", async ({ page }, info) => {
	const { sent } = await openOrg(page);
	await page.goto("/app/org");
	await press(page, /設定をコピーする/);
	const sheet = page.getByRole("dialog");
	const boxes = sheet.getByRole("combobox");
	await boxes.nth(0).selectOption({ index: 1 });
	await boxes.nth(1).selectOption({ index: 2 });
	await inspect(page, info.project.name, "store-copy/choose");
	await sheet.getByRole("button", { name: /確認する/ }).click();
	await expect(sheet.getByText(/1〜12名/)).toBeVisible();
	// コースの席種・時間帯の条件は、コピー先に同じ名前が無いと設定されない
	await expect(sheet.getByText(/同じ名前の席種・受付の時間帯が無いコースは、その条件が設定されず/)).toBeVisible();
	await inspect(page, info.project.name, "store-copy/preview");
	await sheet
		.getByRole("button", { name: /コピーする/ })
		.last()
		.click();
	await expect.poll(() => sent.at(-1)?.path).toMatch(/\/store-copies$/);
	expect(sent.at(-1)!.body).toMatchObject({ revision: "r1" });
});

test("通知の宛先を追加し、確認コードを入力する", async ({ page }, info) => {
	const { sent } = await openOrg(page);
	await page.goto(`${store}/settings/notifications`);
	await press(page, "宛先を追加する");
	const sheet = page.getByRole("dialog");
	await sheet.getByLabel("メールアドレス").fill("kitchen");
	await sheet.getByRole("button", { name: "追加する", exact: true }).click();
	await expect(sheet.getByText("メールアドレスの形式が正しくありません。例: info@example.com")).toBeVisible();
	await sheet.getByLabel("メールアドレス").fill("kitchen@example.com");
	await inspect(page, info.project.name, "store-alerts/add");
	await sheet.getByRole("button", { name: "追加する", exact: true }).click();
	await expect(page.getByText(/481592/)).toBeVisible();
	await inspect(page, info.project.name, "store-alerts/code");
	await page.getByRole("dialog").getByLabel("確認コード").fill("481592");
	await page.getByRole("dialog").getByRole("button", { name: "確認する", exact: true }).click();
	await expect.poll(() => sent.at(-1)?.path).toMatch(/\/recipients\/[^/]+\/code$/);
	expect(sent.at(-1)!.body).toEqual({ code: "481592" });
});

test("確認が完了していない宛先は、コードの入力と削除ができる", async ({ page }, info) => {
	const { sent } = await openOrg(page);
	await page.goto(`${store}/settings/notifications`);
	await press(page, /^hall@example\.com/);
	const sheet = page.getByRole("dialog");
	await inspect(page, info.project.name, "store-alerts/unverified");
	await sheet.getByRole("button", { name: "宛先を削除する", exact: true }).click();
	await page.getByRole("alertdialog").getByRole("button", { name: "宛先を削除する", exact: true }).click();
	await expect
		.poll(() => sent.at(-1))
		.toMatchObject({ method: "DELETE", path: expect.stringMatching(/\/recipients\//) });
});

test("画面に文言が無い種類の通知は、表示せずに設定を残す", async ({ page }) => {
	const { sent } = await openOrg(page);
	await page.goto(`${store}/settings/notifications`);
	await press(page, /^old-address@example\.com/);
	const sheet = page.getByRole("dialog");
	await sheet.getByRole("checkbox", { name: "本日の新しい予約" }).check();
	await sheet.getByRole("button", { name: "保存する", exact: true }).click();
	await expect.poll(() => sent.at(-1)?.method).toBe("PUT");
	expect((sent.at(-1)!.body as { events: string[] }).events.sort()).toEqual(
		[NEWER_EVENT, "reservation.new_today", "reservation.request"].sort(),
	);
});

test("会社の情報から、休止・解約の手続きを開ける", async ({ page }) => {
	await openOrg(page);
	await page.goto("/app/org/profile");
	await page.getByRole("link", { name: "手続きを表示する" }).click();
	await expect(page).toHaveURL(/\/app\/org\/leave$/);
});

test("問い合わせを送る。SSO の設定を相談する", async ({ page }, info) => {
	const { sent } = await openOrg(page, { kind: "empty", hasStore: true });
	await page.goto("/app/help");
	await press(page, "問い合わせる");
	const sheet = page.getByRole("dialog");
	await sheet.getByRole("button", { name: "送信する", exact: true }).click();
	await expect(sheet.getByText("件名を入力してください")).toBeVisible();
	await sheet.getByLabel("件名").fill("印刷について");
	await sheet.getByLabel(/お問い合わせの内容/).fill("日報が印刷できません");
	await inspect(page, info.project.name, "help/ask");
	await sheet.getByRole("button", { name: "送信する", exact: true }).click();
	await expect
		.poll(() => sent.at(-1)?.body)
		.toMatchObject({ organizationId: ORG_ID, subject: "印刷について", body: "日報が印刷できません" });
	await page.goto("/app/org/security");
	await press(page, "設定を相談する");
	await page
		.getByRole("dialog")
		.getByLabel(/ドメイン/)
		.fill("example");
	await page.getByRole("dialog").getByRole("button", { name: "送信する", exact: true }).click();
	await expect(page.getByText("ドメインの形式で入力してください")).toBeVisible();
	await inspect(page, info.project.name, "org-sso/ask");
});
