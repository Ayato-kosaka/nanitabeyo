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

const PUBLIC = ["/", "/features", "/pricing", "/flow", "/terms", "/privacy"];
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

test("部品の見本", async ({ page, guard }) => {
	guard.allow(NETWORK_NOISE);
	const response = await page.goto("/dev/ui");
	await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
	test.skip(await page.getByText("見つかりません").isVisible(), "本番のビルドには入れない");
	expect(response!.ok()).toBe(true);
	await expectTidy(page);
	await expectAccessible(page);
});

test("紹介のページは JavaScript を 1 本も読まない。無い住所は 404 を返す @smoke", async ({ page, request, guard }) => {
	guard.allow(NETWORK_NOISE);
	const scripts: string[] = [];
	page.on("request", (sent) => sent.resourceType() === "script" && scripts.push(sent.url()));
	for (const path of PUBLIC) {
		await page.goto(path);
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
	}
	expect(scripts).toEqual([]);
	expect((await request.get("/no-such-page")).status()).toBe(404);
	expect((await request.get("/app/demo/ledger")).status()).toBe(200);
});
