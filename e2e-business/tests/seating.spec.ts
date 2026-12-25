import { expect, NETWORK_NOISE, test } from "../support/test";
import { ledgerOf, openStore } from "../support/store";

test("変更点だけを見て、1 件を戻し、残りをまとめて確認済みにする @smoke", async ({ page }) => {
	await page.goto("/app/demo/seating");
	const changes = page.getByTestId("seating-changes").getByRole("listitem");
	await expect(changes.first()).toBeVisible({ timeout: 20_000 });
	const before = await changes.count();
	const cancelled = changes.filter({ hasText: "取消" }).first();
	await cancelled.getByRole("button", { name: /前の席割りに戻す/ }).click();
	await expect(page.getByTestId("toast").filter({ hasText: "前の席割りに戻しました" })).toBeVisible();
	await expect(changes).toHaveCount(before - 1);

	await page.getByRole("button", { name: "この席割りで確定する" }).click();
	const ask = page.getByRole("alertdialog");
	if (await ask.isVisible().catch(() => false)) await ask.getByRole("button", { name: "残したまま確定する" }).click();
	await expect(page.getByText("確認後に変更された予約はありません")).toBeVisible();

	// 確定した後に入った予約だけが、次に見る物になる
	await page.goto("/app/demo/reservations/new");
	const result = page.getByTestId("seat-result");
	await expect(result).toBeVisible();
	if ((await result.getAttribute("data-placed")) !== "true") await result.getByRole("button").first().click();
	await page.getByLabel("お名前").fill("久遠寺 透子");
	await page.getByRole("main").getByRole("button", { name: "予約を登録する" }).click();
	await expect(page).toHaveURL(/\/ledger/);
	await page.goto("/app/demo/seating");
	await expect(changes).toHaveCount(1);
	await expect(changes).toContainText("久遠寺 透子");
	await page.getByRole("button", { name: "1件を一括で確認済みにする" }).click();
	await expect(changes).toHaveCount(0);
	await expect(page.getByRole("button", { name: "確定を解除する" })).toBeVisible();
});

test("自動配席の案は、押すまで当てない。押すと卓未定が無くなる", async ({ page }) => {
	await page.goto("/app/demo/seating?date=2026-12-25");
	const apply = page.getByRole("button", { name: /この案で \d+件の卓を割り当てる/ });
	await expect(apply).toBeVisible({ timeout: 20_000 });
	await apply.click();
	await expect(page.getByTestId("toast").filter({ hasText: "件の卓を割り当てました" })).toBeVisible();
	await expect(apply).toBeHidden();
});

test("切れている間は確定できず、理由が見える", async ({ page, context, guard }) => {
	guard.allow(NETWORK_NOISE);
	const store = await openStore(page);
	await page.goto(`${store.root}/seating`);
	await expect(page.getByRole("button", { name: "この席割りで確定する" })).toBeEnabled({ timeout: 20_000 });
	store.isCut = true;
	await context.setOffline(true);
	await expect(page.getByText("オフラインの間は確定できません").first()).toBeVisible({ timeout: 20_000 });
});

test("確定する方法の説明に受付設定の時刻を示し、時刻を設定する画面へのリンクを置く（#2298）", async ({ page }) => {
	const many = ledgerOf("many");
	const store = await openStore(page, {
		ledger: { ...many, settings: { ...many.settings, freezeMinutesBeforeOpen: 1440 } },
	});
	await page.goto(`${store.root}/seating`);
	await expect(page.getByText("開店の1日前に確定します。")).toBeVisible({ timeout: 20_000 });
	await expect(page.getByText("開店の1日前に「席割りの確認」を通知します。")).toBeVisible();
	await expect(page.getByRole("link", { name: "確定する時刻を設定する" })).toHaveAttribute(
		"href",
		`${store.root}/settings/reception#freeze`,
	);
	if (process.env.SHOTS) {
		await page.screenshot({ path: `shots/moves/${test.info().project.name}-seating-mode.png`, fullPage: true });
	}
});

test("受付設定のリンクで席割りを開くと、確定する方法の位置まで表示する（#2298）", async ({ page }) => {
	const store = await openStore(page, { ledger: "many" });
	// 先頭からは「確定する方法」が見えない高さにする
	await page.setViewportSize({ width: page.viewportSize()!.width, height: 480 });
	await page.goto(`${store.root}/seating#mode`);
	await expect(page.getByRole("heading", { name: "確定する方法" })).toBeInViewport({ timeout: 20_000 });
});

test("ホームで «まだ来ていない» 組をお通しすると、対応が必要な項目から消える", async ({ page }) => {
	await page.goto("/app/demo");
	const todos = page.getByTestId("todos");
	const late = todos.getByRole("listitem").filter({ hasText: "が未到着です" });
	await expect(late.first()).toBeVisible({ timeout: 20_000 });
	const before = await late.count();
	await late.first().getByRole("button", { name: "お通しする" }).click();
	await expect(page.getByTestId("toast").filter({ hasText: "お通ししました" })).toBeVisible();
	await expect(late).toHaveCount(before - 1);
});
