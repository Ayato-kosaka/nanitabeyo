import { SCREENS } from "../../app-business/app/nav/screens";
import { expectAccessible, expectTidy } from "../support/checks";
import { openStore } from "../support/store";
import { expect, NETWORK_NOISE, test } from "../support/test";

/**
 * 画面の一覧（app/nav/screens.ts）に載っているものを、全部 1 回ずつ開く。
 * 例外・console のエラー・はみ出し・読み上げの不備があれば落ちる。画面を足すと、ここにも自動で増える。
 */
const pathOf = (path: string) => path.replace(/:\w+/g, "0b6f7c3e-2f0a-4c58-8f0e-8b2e5a1c9d21");
for (const scope of ["store", "org"] as const) {
	const screens = SCREENS.filter((screen) => screen.scope === scope);
	test(`${scope === "store" ? "店" : "会社"}の画面が ${screens.length} 枚とも開く`, async ({ page, guard }) => {
		test.slow();
		guard.allow(NETWORK_NOISE);
		const store = await openStore(page);
		for (const screen of screens) {
			const path = `${scope === "store" ? store.root : "/app/org"}/${pathOf(screen.path)}`.replace(/\/$/, "");
			await test.step(path, async () => {
				await page.goto(path);
				await expect(page.getByRole("main")).not.toBeEmpty();
				await expect(page).not.toHaveTitle("");
				await expect(page.getByRole("alert", { name: /予期しない/ })).toHaveCount(0);
				await expectTidy(page);
				await expectAccessible(page);
			});
		}
	});
}

/** /features・/pricing・/flow は、トップページの節へ移動する（lp.spec.ts が確認する） */
const PUBLIC = ["/", "/demo", "/terms", "/privacy", "/tokushoho"];
for (const theme of ["light", "dark"] as const) {
	test(`ログインの外の画面（${theme === "light" ? "明るい" : "暗い"}）`, async ({ page, guard }) => {
		test.slow();
		guard.allow(NETWORK_NOISE);
		await page.emulateMedia({ colorScheme: theme });
		await openStore(page, { theme });
		// ログイン済みだと /login は中へ送られる
		await page.addInitScript(() => {
			localStorage.removeItem("nb-business-auth");
			localStorage.removeItem("nb-business-dev-token");
		});
		for (const path of [...PUBLIC, "/login", "/invite/abc", "/r/akari", "/m/abc", "/app/start", "/no-such-page"]) {
			await test.step(path, async () => {
				await page.goto(path);
				await expect(page.getByRole("main")).not.toBeEmpty();
				await expect(page).not.toHaveTitle("");
				await expectTidy(page);
				await expectAccessible(page);
			});
		}
	});
}

test("ログインの奥の段と、入れ間違い", async ({ page, guard }) => {
	guard.allow(NETWORK_NOISE);
	// 認証のサーバーへ行くのは正しい動き。実在しない名前なので «つながらない» の見え方になる
	guard.allow(/よそへの通信: https:\/\/pr-check\.supabase\.co/);
	const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
	const look = async (step: string) =>
		test.step(step, async () => {
			await expectTidy(page);
			await expectAccessible(page);
		});
	await page.goto("/login");
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("店舗管理画面にログイン");
	test.skip(await page.getByText("ログインを設定していません").isVisible(), "VITE_SUPABASE_URL を入れた build で見る");

	await press("ログイン");
	await expect(page.getByLabel("メールアドレス")).toHaveAttribute("aria-invalid", "true");
	await look("メールが空");
	await page.getByLabel("メールアドレス").fill("owner@example.com");
	await page.getByLabel("パスワード", { exact: true }).fill("a-long-passphrase");
	await page.getByLabel("パスワードを表示する").check();
	await expect(page.getByLabel("パスワード", { exact: true })).toHaveAttribute("type", "text");
	await press("ログイン");
	await expect(page.getByRole("alert")).toBeVisible();
	await look("つながらない");
	await press("メールに届くコードでログイン");
	await look("数字で入る");
	await press("会社のアカウントでログイン");
	await look("会社のアカウント");
	await press("戻る");
	await press("店舗の共用端末を登録する");
	await look("端末の登録");
	await press("戻る");
	await press("店舗を新規登録する");
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("店舗の登録");
	await look("登録");
});

test("部品の見本", async ({ page, guard }) => {
	guard.allow(NETWORK_NOISE);
	const response = await page.goto("/dev/ui");
	await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
	test.skip(await page.getByText("見つかりません").isVisible(), "本番のビルドには入れない");
	expect(response!.ok()).toBe(true);
	await expectTidy(page);
	await expectAccessible(page);
});

test("紹介のページは、申込みフォーム・見本の台帳・計測のほかに JavaScript を読まない。無い住所は 404 を返す @smoke", async ({
	page,
	request,
	guard,
}) => {
	guard.allow(NETWORK_NOISE);
	const scripts: string[] = [];
	page.on("request", (sent) => sent.resourceType() === "script" && scripts.push(sent.url()));
	for (const path of PUBLIC.filter((item) => item !== "/demo")) {
		await page.goto(path);
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
	}
	expect([...new Set(scripts.map((url) => new URL(url).pathname))].sort()).toEqual(["/lp-measure.js", "/lp.js"]);
	expect((await request.get("/no-such-page")).status()).toBe(404);
	expect((await request.get("/app/demo/ledger")).status()).toBe(200);
});
