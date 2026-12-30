import type { Page } from "@playwright/test";
import { expectAccessible, expectTidy } from "../support/checks";
import { INVITE_TOKEN, openOrg, ORG_ID, type OrgKind } from "../support/org";
import { openStore, STORE_ID } from "../support/store";
import { expect, NETWORK_NOISE, test } from "../support/test";

/** 会社の画面と 「スタッフと端末」。状態ごとに開いて、はみ出し・押す大きさ・読み上げを見る */
type State = OrgKind | "error" | "offline" | "forbidden";
const store = `/app/${STORE_ID}`;
const SCREENS: readonly { name: string; path: string; see: Partial<Record<State, string | RegExp>> }[] = [
	{
		name: "org-stores",
		path: "/app/org",
		see: {
			many: "312組 1,048名",
			one: "28組 84名",
			empty: "登録されている店舗はありません",
			error: "表示できませんでした",
			offline: "インターネットに接続されていません",
			forbidden: /権限/,
		},
	},
	{
		name: "org-members",
		path: "/app/org/members",
		see: {
			many: "Maximiliana von Habsburg-Lothringen",
			one: "宇佐美 千歳",
			error: "表示できませんでした",
			offline: "インターネットに接続されていません",
			forbidden: /権限/,
		},
	},
	{
		name: "org-roles",
		path: "/app/org/roles",
		see: { many: "予約と台帳", error: "表示できませんでした", forbidden: /権限/ },
	},
	{
		name: "org-groups",
		path: "/app/org/groups",
		see: {
			many: "焼鳥と土鍋の店",
			empty: "店舗グループはありません",
			error: "表示できませんでした",
			forbidden: /権限/,
		},
	},
	{
		name: "org-security",
		path: "/app/org/security",
		see: { many: /未設定の担当者が/, one: "全員が設定済みです", error: "表示できませんでした" },
	},
	{
		name: "org-audit",
		path: "/app/org/audit",
		see: {
			many: "権限がなく、実行されませんでした",
			one: "メンバーの役割を変更しました",
			empty: "操作の記録はありません",
			error: "表示できませんでした",
			offline: "インターネットに接続されていません",
		},
	},
	{
		name: "store-staff",
		path: `${store}/settings/staff`,
		see: {
			many: "暗証番号がロック中",
			one: "早乙女",
			empty: "登録されているスタッフはありません",
			error: "表示できませんでした",
			forbidden: /権限/,
		},
	},
	{
		name: "store-devices",
		path: `${store}/settings/staff?tab=devices`,
		see: { many: "未送信の操作 4件", one: "レジ横の iPad", empty: "登録されている店舗の端末はありません" },
	},
	{
		name: "store-logins",
		path: `${store}/settings/staff?tab=logins`,
		see: { many: "朝倉 すみれ", one: "宇佐美 千歳" },
	},
	{ name: "store-log", path: `${store}/settings/staff?tab=log`, see: { many: "権限がなく、実行されませんでした" } },
	{ name: "choose-store", path: "/app?all=1", see: { many: "灯り 梅田", empty: "登録されている店舗はありません" } },
	{ name: "my-settings", path: "/app/me", see: { many: "不明な端末", error: "表示できませんでした" } },
	{ name: "invite", path: `/invite/${INVITE_TOKEN}`, see: { many: "灯り商店に招待されています" } },
];
const isShooting = !!process.env.SHOTS;
/** スマホでは表を隠してカードを出すので、見えているほうを選ぶ */
const shown = (page: Page, text: string | RegExp) => page.getByText(text).filter({ visible: true }).first();
const inspect = async (page: Page, project: string, shot: string) => {
	await page.evaluate(() => document.fonts.ready);
	if (isShooting)
		await page.screenshot({ path: `shots/${shot.replace("/", `/${project}-`)}.png`, animations: "disabled" });
	await expectTidy(page);
	await expectAccessible(page);
};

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
				await openOrg(page, {
					kind: ["one", "empty"].includes(state) ? (state as OrgKind) : "many",
					permissions: state === "forbidden" ? [] : undefined,
					isBroken: state === "error",
					hasStore: screen.path.startsWith(store),
					theme,
				});
				const isStorePage = screen.path.startsWith(store);
				const ledgerArrival = state === "offline" && isStorePage ? page.waitForResponse(/\/snapshot\?/) : null;
				await page.goto(screen.path);
				if (state === "offline") {
					await expect(shown(page, screen.see.many!)).toBeVisible();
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

const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true }).click();

test("メンバーを招待する → リンクを渡す", async ({ page }, info) => {
	const { sent } = await openOrg(page);
	await page.goto("/app/org/members");
	await press(page, "メンバーを招待する");
	const sheet = page.getByRole("dialog");
	await sheet.getByRole("button", { name: "招待リンクを作成する" }).click();
	await expect(sheet.getByLabel("メールアドレス", { exact: true })).toHaveAttribute("aria-invalid", "true");
	await sheet.getByLabel("名前").fill("朝倉 すみれ");
	await sheet.getByLabel("メールアドレス", { exact: true }).fill("sumire@example.com");
	await sheet.getByRole("combobox", { name: "担当する店舗" }).selectOption({ label: "灯り 梅田" });
	await inspect(page, info.project.name, "org-members/invite");
	await sheet.getByRole("button", { name: "招待リンクを作成する" }).click();
	await expect(page.getByText("メールは送信されません")).toBeVisible();
	await expect(sheet.getByLabel("招待リンク", { exact: true })).toHaveValue(new RegExp(`/invite/${INVITE_TOKEN}$`));
	await inspect(page, info.project.name, "org-members/invited");
	expect(sent).toHaveLength(1);
	expect(sent[0]).toMatchObject({
		path: `/v1/business/organizations/${ORG_ID}/invitations`,
		body: { name: "朝倉 すみれ", email: "sumire@example.com", roles: [{ role: "staff", groupId: null }] },
	});
});

test("招待メールの送信の結果: 送信したことと、送信できなかったときの渡し方を表示する（#2267）", async ({
	page,
}, info) => {
	for (const [delivery, text] of [
		["sent", "sumire@example.com に送信しました。未達の場合は、下のリンクを本人へ送付してください。"],
		["failed", "sumire@example.com にメールを送信できませんでした。下のリンクをコピーして、本人に送ってください。"],
	] as const) {
		await openOrg(page, { delivery });
		await page.goto("/app/org/members");
		await press(page, "メンバーを招待する");
		const sheet = page.getByRole("dialog");
		await sheet.getByLabel("名前").fill("朝倉 すみれ");
		await sheet.getByLabel("メールアドレス", { exact: true }).fill("sumire@example.com");
		await sheet.getByRole("combobox", { name: "担当する店舗" }).selectOption({ label: "灯り 梅田" });
		await sheet.getByRole("button", { name: "招待リンクを作成する" }).click();
		await expect(sheet.getByText(text)).toBeVisible();
		const copy = sheet.getByRole("button", { name: "リンクをコピーする" });
		await expect(copy).toHaveCount(1);
		// 閉じるとリンクを表示できない。本人へ送る必要があるときは、コピーを主な操作にする
		await expect(sheet.locator("[data-cta]")).toHaveText(delivery === "failed" ? "リンクをコピーする" : "閉じる");
		await inspect(page, info.project.name, `org-members/invited-${delivery}`);
	}
});

test("メンバーの役割を変える・理由を選んで利用を停止する", async ({ page }, info) => {
	const { sent } = await openOrg(page);
	await page.goto("/app/org/members");
	await press(page, /早乙女 京香さんの詳細を表示する/);
	await page.getByRole("combobox", { name: "役割" }).selectOption({ label: "本部" });
	await expect(page.getByRole("combobox", { name: "担当する店舗" })).toHaveCount(0);
	await inspect(page, info.project.name, "org-members/edit");
	await press(page, "保存する");
	await expect
		.poll(() => sent.at(-1))
		.toMatchObject({
			method: "PATCH",
			body: { roles: [{ role: "admin", storeId: null, groupId: null }] },
		});
	await press(page, /鳴海 遥斗さんの詳細を表示する/);
	await press(page, "利用を停止する");
	const asking = page.getByRole("alertdialog");
	await asking.getByRole("combobox", { name: "理由" }).selectOption({ label: "退職" });
	await inspect(page, info.project.name, "org-members/suspend");
	await asking.getByRole("button", { name: "利用を停止する" }).click();
	await expect.poll(() => sent.at(-1)?.path).toMatch(/\/suspend$/);
	expect(sent.at(-1)!.body).toEqual({ reason: "left" });
});

test("役割でできることを変えると、対象の人を見せてから保存する", async ({ page }, info) => {
	const { sent } = await openOrg(page);
	await page.goto("/app/org/roles");
	if (info.project.name === "phone") await page.getByRole("radio", { name: "スタッフ" }).click();
	await page.getByRole("checkbox", { name: "スタッフ: 料理とコースの変更" }).first().click();
	// 固定の見出しと保存の帯に隠れた行は小さく測られるので、全部の行が見える高さで検査する
	const size = page.viewportSize()!;
	await page.setViewportSize({ ...size, height: 4000 });
	await inspect(page, info.project.name, "org-roles/changed");
	await page.setViewportSize(size);
	if (isShooting)
		await page.screenshot({ path: `shots/org-roles/${info.project.name}-savebar.png`, animations: "disabled" });
	await press(page, "保存する");
	await expect(page.getByText("スタッフ: メンバー 28名・店舗の端末 24名")).toBeVisible();
	await inspect(page, info.project.name, "org-roles/confirm");
	await press(page, "変更する");
	await expect.poll(() => sent.map((row) => row.path)).toEqual([`/v1/business/organizations/${ORG_ID}/roles/staff`]);
});

test("端末を登録する → コードを発行する → 登録完了が表示される → 登録を解除する", async ({ page }, info) => {
	const { sent, claimDevice } = await openOrg(page, { kind: "one" });
	await page.goto(`${store}/settings/staff?tab=devices`);
	await press(page, "端末を登録する");
	await page.getByLabel("端末の名前").fill("ホールの iPad");
	await inspect(page, info.project.name, "store-devices/new");
	await press(page, "登録コードを発行する");
	await expect(page.getByText("K7QM-4XPT")).toBeVisible();
	await inspect(page, info.project.name, "store-devices/code");
	claimDevice();
	await expect(page.getByText("ホールの iPadを登録しました")).toBeVisible();
	await page.getByRole("button", { name: "閉じる", exact: true }).last().click();
	await page.getByRole("button", { name: /^ホールの iPad/ }).click();
	await press(page, "登録を解除する");
	const asking = page.getByRole("alertdialog");
	await inspect(page, info.project.name, "store-devices/revoke");
	await asking.getByRole("button", { name: "登録を解除する" }).click();
	await expect.poll(() => sent.at(-1)?.path).toMatch(/reason=lost$/);
});

test("スタッフを追加する・暗証番号の桁を確認する・並べ替える", async ({ page }, info) => {
	const { sent } = await openOrg(page);
	await page.goto(`${store}/settings/staff`);
	await press(page, "スタッフを追加する");
	await page.getByLabel("名前").fill("湊");
	await page.getByRole("radio", { name: /店長/ }).click();
	await page.getByLabel("暗証番号").fill("1357");
	await press(page, "保存する");
	await expect(page.getByText("6桁の数字を入力してください")).toBeVisible();
	await inspect(page, info.project.name, "store-staff/new");
	await page.getByLabel("暗証番号").fill("135792");
	await press(page, "保存する");
	await expect.poll(() => sent.at(-1)?.body).toMatchObject({ name: "湊", role: "manager", pin: "135792" });
	// 短い完了通知でも、閉じるボタンは文と同じ行に並ぶ。表示の動きの途中で測らないように、2 つを同時に測る
	const toast = page.getByTestId("toast").filter({ hasText: "保存しました" });
	await expect(toast).toBeVisible();
	const gap = await toast.evaluate((box) => {
		const [text, close] = [box.querySelector("p")!, box.querySelector("button")!].map((part) => {
			const { top, height } = part.getBoundingClientRect();
			return top + height / 2;
		});
		return Math.abs(text! - close!);
	});
	expect(gap).toBeLessThan(2);
	await press(page, "並べ替える");
	await press(page, "早乙女さんを下へ");
	await inspect(page, info.project.name, "store-staff/reorder");
	await press(page, "並べ替えを終了する");
	await expect.poll(() => sent.at(-1)?.path).toMatch(/\/staff-order$/);
	await expect(page.getByRole("button", { name: "並べ替える", exact: true })).toBeVisible();
	await page.getByRole("button", { name: /^Maximiliana/ }).click();
	await inspect(page, info.project.name, "store-staff/edit");
});

test("操作の履歴を、理由を入れてダウンロードする", async ({ page }, info) => {
	await openOrg(page);
	await page.goto("/app/org/audit");
	await press(page, "CSV をダウンロードする");
	await press(page, "CSV をダウンロードする");
	await expect(page.getByText("理由を入力してください", { exact: true })).toBeVisible();
	await inspect(page, info.project.name, "org-audit/export");
	await page
		.getByRole("dialog")
		.getByLabel(/ダウンロードの理由/)
		.fill("社内の確認のため");
	const download = page.waitForEvent("download");
	await press(page, "CSV をダウンロードする");
	expect((await download).suggestedFilename()).toBe("audit_20261224.csv");
	await expect(page.getByText("1件をダウンロードしました")).toBeVisible();
});

test("店舗グループと、暗証番号の設定", async ({ page }, info) => {
	const { sent } = await openOrg(page);
	await page.goto("/app/org/groups");
	await page.getByRole("button", { name: /^関西/ }).click();
	await inspect(page, info.project.name, "org-groups/edit");
	await press(page, "保存する");
	await expect.poll(() => sent.at(-1)?.method).toBe("PUT");
	await page.goto("/app/org/security");
	await page.getByRole("switch", { name: "全員に二段階認証を必須にする" }).click();
	await inspect(page, info.project.name, "org-security/require");
	await page.getByRole("button", { name: "戻る" }).click();
	await page.getByRole("button", { name: /^灯り 梅田/ }).click();
	await inspect(page, info.project.name, "org-security/pin");
});

test("共用端末は、本人のアカウントが必要な API を呼ばない", async ({ page }) => {
	const asked: string[] = [];
	page.on("request", (request) => asked.push(new URL(request.url()).pathname));
	await openStore(page, { isSharedDevice: true });
	await page.goto("/app");
	await expect(page).toHaveURL(new RegExp(`${STORE_ID}/ledger`));
	await page.goto("/app/me");
	await expect(page.getByRole("radio", { name: "暗い" })).toBeVisible();
	await expect(page.getByText("ログインの期限が切れました")).toHaveCount(0);
	expect(asked).toContain("/v1/business/me");
	expect(asked.filter((path) => path.startsWith("/v1/business/me/"))).toEqual([]);
});
