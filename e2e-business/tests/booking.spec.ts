import { expect, NETWORK_NOISE, test } from "../support/test";
import { openStore } from "../support/store";

const DEMO = "/app/demo";

test("電話を受けながら、1 枚の画面で入れて、直して、直した所だけを戻せる @smoke", async ({ page }) => {
	await page.goto(`${DEMO}/reservations/new?date=2026-12-26`);
	await page.getByRole("button", { name: "3名", exact: true }).click();
	const result = page.getByTestId("seat-result");
	await expect(result).toContainText(/に配席します|空き/);
	const way = result.getByRole("button").first();
	// 満席の時刻なら、出ている «入れる方法» を 1 回押すだけで入る
	if ((await result.getAttribute("data-placed")) !== "true") await way.click();
	await expect(result).toHaveAttribute("data-placed", "true");
	await page.getByLabel("お名前").fill("久遠寺 透子");
	await page.getByRole("main").getByRole("button", { name: "予約を登録する" }).click();

	// 入れたら、台帳でその予約が開いている
	await expect(page).toHaveURL(/\/ledger\?date=2026-12-26&r=/);
	await page.getByRole("link", { name: "予約の内容・変更履歴を開く" }).click();
	await expect(page.getByRole("heading", { name: "久遠寺 透子 様" })).toBeVisible();

	await page.getByRole("button", { name: "変更する", exact: true }).click();
	await page.getByRole("button", { name: "2名", exact: true }).click();
	await page.getByLabel("予約メモ").fill("窓ぎわを希望");
	await page.getByRole("button", { name: "変更を保存する" }).click();
	const history = page.getByTestId("history");
	await expect(history).toContainText("人数 3 → 2");
	await expect(history).toContainText("予約メモ 窓ぎわを希望");
	await expect(history).toContainText("予約の登録");

	await history.getByRole("button", { name: "この変更を元に戻す" }).first().click();
	await expect(history).toContainText("操作の取り消し");
	await expect(page.getByRole("banner").or(page.locator("header")).filter({ hasText: "久遠寺" })).toContainText("3名");
	await expect(page.getByLabel("予約メモ")).toHaveValue("");
});

test("前に来た人は、電話番号を打つと名前とアレルギーが出る", async ({ page }) => {
	await page.goto(`${DEMO}/ledger/list`);
	const row = page.locator("[data-row]", { hasText: "清水 由美" });
	await row.getByRole("button").first().click();
	const phone = await page.locator("a[href^='tel:']").first().getAttribute("href");
	await page.goto(`${DEMO}/reservations/new`);
	await page.getByLabel(/^電話番号/).fill(phone!.replace("tel:+81", "0"));
	await expect(page.getByLabel("お名前")).toHaveValue("清水 由美");
	await expect(page.getByRole("button", { name: "えび", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("日の分からないリンクからでも、予約の画面が開く", async ({ page, guard }) => {
	guard.allow(/404 \(Not Found\)/);
	const store = await openStore(page);
	const row = Object.values(store.state.reservations).find((item) => item.guestName === "清水 由美")!;
	await page.goto(`${store.root}/reservations/${row.id}`);
	await expect(page.getByRole("heading", { name: "清水 由美 様" })).toBeVisible();
	await page.goto(`${store.root}/reservations/00000000-0000-4000-8000-000000000000`);
	await expect(page.getByText("該当する予約はありません")).toBeVisible();
});

test("切れている間は、電話でどう答えるかを出して、仮で受ける", async ({ page, context, guard }, { project }) => {
	test.skip(project.name === "phone", "同じ部品なので、広い画面で見る");
	guard.allow(NETWORK_NOISE);
	const store = await openStore(page, { ledger: "one" });
	await page.goto(`${store.root}/ledger`);
	await expect(page.getByTestId("timeline")).toBeVisible();
	store.isCut = true;
	await context.setOffline(true);
	await expect(page.getByTestId("strip-offline")).toBeVisible({ timeout: 15_000 });
	await page.getByRole("button", { name: "予約を登録する" }).click();
	const form = page.getByRole("dialog", { name: "予約の登録" });
	await expect(form.getByTestId("seat-result")).toContainText("仮予約で登録できます");
	await form.getByLabel("お名前").fill("久遠寺 透子");
	await form.getByRole("button", { name: "仮予約で登録する" }).click();
	await expect(page.getByTestId("toast")).toContainText(
		/久遠寺 透子 様の予約を仮予約として登録しました（.+）。予約は未確定です/,
	);
	await expect(page.locator("[data-card]", { hasText: "久遠寺 透子" })).toContainText("仮予約");

	store.isCut = false;
	await context.setOffline(false);
	await expect(page.getByTestId("strip-offline")).toBeHidden({ timeout: 30_000 });
	await expect(page.locator("[data-card]", { hasText: "久遠寺 透子" })).not.toContainText("仮予約");
	// 空席がある時刻の仮予約には、お客様への折り返しの連絡は要らない（#2368）
	expect(Object.values(store.state.inbox).filter((item) => item.payload.code === "callback")).toEqual([]);
});
