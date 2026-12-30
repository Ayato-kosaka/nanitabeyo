import { expect, NETWORK_NOISE, test } from "../support/test";
import { ledgerOf, openStore } from "../support/store";

test("変更点だけを見て、1 件を戻し、残りをまとめて確認済みにする @smoke", async ({ page }) => {
	await page.goto("/app/demo/seating");
	const changes = page.getByTestId("seating-changes").getByRole("listitem");
	await expect(changes.first()).toBeVisible({ timeout: 20_000 });
	const before = await changes.count();
	const cancelled = changes.filter({ hasText: "キャンセル" }).first();
	await cancelled.getByRole("button", { name: /を変更前の配席に戻す$/ }).click();
	await expect(page.getByTestId("toast").filter({ hasText: "を変更前の配席に戻しました" })).toBeVisible();
	await expect(changes).toHaveCount(before - 1);

	await page.getByRole("button", { name: "この配席で確定する" }).click();
	const ask = page.getByRole("alertdialog");
	if (await ask.isVisible().catch(() => false)) await ask.getByRole("button", { name: "未配席のまま確定する" }).click();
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
	await expect(page.getByRole("button", { name: "配席の確定を解除する" })).toBeVisible();
});

test("自動配席の案は、押すまで当てない。押すと卓未定が無くなる", async ({ page }) => {
	await page.goto("/app/demo/seating?date=2026-12-25");
	const apply = page.getByRole("button", { name: /この案で \d+件を配席する/ });
	await expect(apply).toBeVisible({ timeout: 20_000 });
	await apply.click();
	await expect(page.getByTestId("toast").filter({ hasText: "件を配席しました" })).toBeVisible();
	await expect(apply).toBeHidden();
});

test("切れている間は確定できず、理由が見える", async ({ page, context, guard }) => {
	guard.allow(NETWORK_NOISE);
	const store = await openStore(page);
	await page.goto(`${store.root}/seating`);
	await expect(page.getByRole("button", { name: "この配席で確定する" })).toBeEnabled({ timeout: 20_000 });
	store.isCut = true;
	await context.setOffline(true);
	await expect(
		page.getByText("オフラインの場合は、配席を確定できません。接続が回復してから操作してください。").first(),
	).toBeVisible({ timeout: 20_000 });
});

test("配席の確定方法の説明に受付設定の時刻を示し、時刻を設定する画面へのリンクを置く（#2298）", async ({ page }) => {
	const many = ledgerOf("many");
	const store = await openStore(page, {
		ledger: { ...many, settings: { ...many.settings, freezeMinutesBeforeOpen: 1440 } },
	});
	await page.goto(`${store.root}/seating`);
	await expect(page.getByText("開店の1日前に確定します。")).toBeVisible({ timeout: 20_000 });
	await expect(page.getByText("開店の1日前に「配席の確認」を通知します。")).toBeVisible();
	await expect(page.getByRole("link", { name: "確定する時刻を設定する" })).toHaveAttribute(
		"href",
		`${store.root}/settings/reception#freeze`,
	);
	if (process.env.SHOTS) {
		await page.screenshot({ path: `shots/moves/${test.info().project.name}-seating-mode.png`, fullPage: true });
	}
});

test("受付設定のリンクで配席を開くと、配席の確定方法の位置まで表示する（#2298）", async ({ page }) => {
	const store = await openStore(page, { ledger: "many" });
	// 先頭からは「配席の確定方法」が見えない高さにする
	await page.setViewportSize({ width: page.viewportSize()!.width, height: 480 });
	await page.goto(`${store.root}/seating#mode`);
	await expect(page.getByRole("heading", { name: "配席の確定方法" })).toBeInViewport({ timeout: 20_000 });
});

test("ホームで 未到着の組を着席にすると、要対応から消える", async ({ page }) => {
	await page.goto("/app/demo");
	const todos = page.locator("section").filter({ has: page.getByRole("heading", { name: "要対応の予約" }) });
	// 狭い画面では、表が 1 件ずつの一覧に変わる
	const late = todos.getByRole("row").or(todos.getByRole("listitem")).filter({ hasText: "未到着" });
	await expect(late.first()).toBeVisible({ timeout: 20_000 });
	const before = await late.count();
	await late.first().getByRole("button", { name: "着席する" }).click();
	await expect(page.getByTestId("toast").filter({ hasText: "着席中に変更しました" })).toBeVisible();
	await expect(late).toHaveCount(before - 1);
});
