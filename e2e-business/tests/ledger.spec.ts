import { Ledger } from "../support/ledger";
import { expect, test } from "../support/test";

const GUEST = { name: "二階堂 早苗", phone: "090-0000-4821" };

test("予約を入れて、動かして、着席から退店まで @smoke", async ({ page }, { project }) => {
	const ledger = new Ledger(page);
	await ledger.open();
	await ledger.makeRoom(2);
	const before = await page.getByTestId("day-summary").textContent();

	await ledger.create(GUEST);
	await expect(ledger.toast("二階堂 早苗")).toBeVisible();
	await expect(page.getByTestId("day-summary")).not.toHaveText(before!);

	const from = await ledger.tableOf(GUEST.name);
	const to = await ledger.emptyTable(GUEST.name);
	const move = () =>
		project.name === "phone"
			? ledger.changeTable(GUEST.name, to)
			: ledger.dragTo(GUEST.name, to, project.name === "ipad" ? "touch" : "mouse");
	await move();
	await expect.poll(() => ledger.tableOf(GUEST.name)).toBe(to);
	await ledger.toast("移動しました").getByRole("button", { name: "元に戻す" }).last().click();
	await expect.poll(() => ledger.tableOf(GUEST.name)).toBe(from);
	await move();
	await expect.poll(() => ledger.tableOf(GUEST.name)).toBe(to);

	await ledger.press(GUEST.name, "着席する");
	await expect(page.getByTestId("panel-status")).toHaveText("着席中");
	await expect(ledger.card(GUEST.name)).toHaveAttribute("data-status", "seated");

	await ledger.press(GUEST.name, "退店する");
	await expect(ledger.card(GUEST.name)).toHaveAttribute("data-status", "left");

	// 読み直しても残っている
	await page.reload();
	await expect(ledger.card(GUEST.name)).toHaveAttribute("data-status", "left");
});

test("ふさがっている卓へ動かすと、動かずに理由が出る", async ({ page }, { project }) => {
	test.skip(project.name !== "pc", "同じ判定を通るので 1 つの大きさで見る");
	const ledger = new Ledger(page);
	await ledger.open();
	const card = ledger.timeline.locator("[data-card][data-status=confirmed]").nth(4);
	const id = await card.getAttribute("data-card");
	const box = (await card.boundingBox())!;
	await page.mouse.move(box.x + 30, box.y + 20);
	await page.mouse.down();
	await page.mouse.move(box.x + 38, box.y + 26, { steps: 3 });
	const busy = ledger.timeline
		.locator("[data-lane][data-fit=no]", { has: page.locator("[data-status=seated]") })
		.first();
	const lane = (await busy.boundingBox())!;
	await page.mouse.move(box.x + 30, lane.y + 26, { steps: 10 });
	await expect(page.getByTestId("drag-ghost").getByRole("status")).toContainText(/重複します|名までです/);
	await page.mouse.up();
	await expect(page.getByTestId("toast")).toBeVisible();
	await expect(page.getByTestId("drag-ghost")).toBeHidden();
	const after = (await ledger.timeline.locator(`[data-card="${id}"]`).boundingBox())!;
	expect(Math.abs(after.y - box.y)).toBeLessThan(2);
});

test("キーボードだけで、入れて詳細を開いて閉じられる", async ({ page }, { project }) => {
	test.skip(project.name !== "pc", "キーボードは事務所の PC で使う");
	const ledger = new Ledger(page);
	await ledger.open();
	const add = page.getByRole("button", { name: "予約を登録する" });
	await add.focus();
	await page.keyboard.press("Enter");
	const form = page.getByRole("dialog", { name: "予約の登録" });
	await expect(form).toBeVisible();
	await form.getByLabel("お名前").focus();
	await page.keyboard.type("Ximena Quispe-Huamán");
	await page.keyboard.press("Enter");
	await expect(form).toBeHidden();
	const card = ledger.card("Ximena");
	await card.focus();
	await page.keyboard.press("Enter");
	await expect(ledger.panel).toContainText("Ximena Quispe-Huamán");
	// 詳細を開くと焦点が詳細へ移り、閉じると元の予約へ戻る
	await expect(ledger.panel.getByRole("heading", { name: /Ximena/ })).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(ledger.panel).toBeHidden();
	await expect(card).toBeFocused();
	// 表には Tab 1 回で入り、矢印キーで隣の予約へ移る
	await ledger.timeline.focus();
	await page.keyboard.press("ArrowDown");
	const first = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.card);
	expect(first).toBeTruthy();
	await page.keyboard.press("ArrowDown");
	await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement).dataset.card)).not.toBe(first);
});

test("スマートフォン: 登録の画面は、表示中の画面と日付のまま下から開く", async ({ page }, { project }) => {
	test.skip(project.name !== "phone", "下の移動はスマートフォンにだけある");
	const ledger = new Ledger(page);
	await ledger.open();
	await page.getByRole("button", { name: "翌日" }).click();
	await page.getByRole("link", { name: "フロア", exact: true }).click();
	await expect(page).toHaveURL(/\/ledger\/floor\?date=/);
	const { pathname, searchParams } = new URL(page.url());
	await page.getByRole("link", { name: "予約登録" }).click();
	const form = page.getByRole("dialog", { name: "予約の登録" });
	await expect(form).toBeVisible();
	await form.getByRole("button", { name: "閉じる" }).click();
	await expect(form).toBeHidden();
	const after = new URL(page.url());
	expect([after.pathname, after.searchParams.get("date")]).toEqual([pathname, searchParams.get("date")]);
});
