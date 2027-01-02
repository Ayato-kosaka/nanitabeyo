import { expectAccessible, expectTidy } from "../support/checks";
import { SCREENS, type ScreenState } from "../support/screens";
import { openStore, type FakeStore, type LedgerKind } from "../support/store";
import { expect, NETWORK_NOISE, test } from "../support/test";

const LEDGERS: readonly ScreenState[] = ["empty", "one", "many", "no_tables"];
/** `pnpm --filter e2e-business shots` のときだけ画像に残す */
const isShooting = !!process.env.SHOTS;

for (const screen of SCREENS) {
	for (const [key, text] of Object.entries(screen.see)) {
		const state = key as ScreenState;
		// 暗い画面は、中身がいちばん多い状態で見れば足りる
		for (const theme of state === "many" ? (["light", "dark"] as const) : (["light"] as const)) {
			test(`${screen.name} / ${state}${theme === "dark" ? " / 暗い画面" : ""}`, async ({
				page,
				context,
				guard,
			}, info) => {
				if (state === "error" || state === "offline") guard.allow(NETWORK_NOISE);
				if (screen.allows) guard.allow(screen.allows);
				const store: FakeStore = await openStore(page, {
					ledger: LEDGERS.includes(state) ? (state as LedgerKind) : "many",
					permissions: state === "forbidden" ? [] : undefined,
					isBroken: state === "error",
					theme,
					features: screen.features,
				});
				const ledgerArrival = state === "offline" ? page.waitForResponse(/\/snapshot\?/) : null;
				await page.goto(store.root + screen.path);
				if (state === "offline") {
					await expect(
						page
							.getByText(screen.see.many ?? /./)
							.filter({ visible: true })
							.first(),
					).toBeVisible();
					// 代用の店は切ったあとでも答えるので、台帳が後から届くと画面は «つながった» と読む。届いてから切る
					await (await ledgerArrival)?.finished();
					await context.setOffline(true);
				}
				// 一覧の部品は表とカードの両方を持ち、幅で片方を隠す。見えている方を確かめる
				await expect(page.getByText(text).filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 });
				await page.evaluate(() => document.fonts.ready);
				if (isShooting) {
					await page.screenshot({
						path: `shots/${screen.name}/${info.project.name}-${state}${theme === "dark" ? "-dark" : ""}.png`,
						animations: "disabled",
					});
				}
				await expectTidy(page);
				await expectAccessible(page);
			});
		}
	}
}

test("別の画面は先頭から表示し、「戻る」では離れたときの位置に合わせる", async ({ page }) => {
	const store = await openStore(page, { ledger: "many" });
	await page.goto(store.root);
	const main = page.getByRole("main");
	const top = () => main.evaluate((node) => Math.round(node.scrollTop));
	const link = main.getByRole("link", { name: "予約一覧を開く" });
	await link.scrollIntoViewIfNeeded();
	const left = await top();
	expect(left).toBeGreaterThan(100);
	await link.click();
	await expect(page).toHaveURL(/\/ledger\/list/);
	// 選択したリンクが無くなった後も、キーボードの操作を本文から続けられる
	await expect(main).toBeFocused();
	expect(await top()).toBe(0);
	await page.goBack();
	await expect(link).toBeVisible();
	await expect.poll(async () => Math.abs((await top()) - left)).toBeLessThanOrEqual(2);
});

test("端末の時計が店舗の時刻とずれていても、要対応の件数は、上部バー・左の移動・ホームで一致する", async ({
	page,
}, info) => {
	const store = await openStore(page, { ledger: "many" });
	await page.goto(store.root);
	const main = page.getByRole("main");
	await expect(main.getByText("3件", { exact: true }).first()).toBeVisible();
	// 次の時刻の更新（15 秒ごと）を待たずに一致すること
	const inbox = page
		.getByRole("navigation")
		.getByRole("link", { name: /^受付管理/ })
		.filter({ visible: true });
	await expect(inbox).toContainText("3", { timeout: 2000 });
	if (info.project.name !== "phone") {
		await expect(page.getByRole("banner").getByText("要対応 3件")).toBeVisible({ timeout: 2000 });
	}
});
