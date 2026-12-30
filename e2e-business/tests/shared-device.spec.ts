import { Ledger } from "../support/ledger";
import { openStore, pinOf, ROSTER, SECOND_FACTOR_CODE } from "../support/store";
import { expect, NETWORK_NOISE, test } from "../support/test";
import type { Locator } from "@playwright/test";

/** 店に置く共用の端末。押す人は番号で切り替わり、店長の操作は «この 1 回だけ» 許してもらう */
const [manager, hall] = ROSTER;
/** すぐに着席にできる予約（卓が決まっていて、その卓にいまのお客様も、到着が遅れているお客様もいない） */
const expected = (ledger: Ledger) =>
	ledger.timeline
		.locator("[data-lane]")
		.filter({ hasNot: ledger.page.locator("[data-status=seated], [data-status=paid], [data-status=late]") })
		.locator("[data-card][data-status=confirmed]")
		.first();
const typePin = async (dialog: Locator, pin: string) => {
	for (const digit of pin) await dialog.getByRole("button", { name: digit, exact: true }).click();
};

test("見るだけなら聞かず、押したときに «だれ？» を聞いて、その人の名前で残す", async ({ page, guard }) => {
	guard.allow(NETWORK_NOISE);
	const store = await openStore(page, { isSharedDevice: true });
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	await expect(page.getByRole("dialog")).toHaveCount(0);

	await expected(ledger).click();
	await ledger.panel.getByRole("button", { name: "着席する", exact: true }).click();
	const who = page.getByRole("dialog", { name: "操作する担当者を選択してください" });
	await who.getByRole("button", { name: hall!.name }).click();
	const pad = page.getByRole("dialog", { name: `${hall!.name}さんの暗証番号` });
	await typePin(pad, "0000");
	await expect(pad.getByRole("alert")).toHaveText("暗証番号が正しくありません");
	await typePin(pad, pinOf(hall!));
	await expect(pad).toBeHidden();

	await expect.poll(() => store.received.length).toBe(1);
	expect(store.received[0]!.actor).toEqual({ kind: "staff", id: hall!.id, name: hall!.name });
	await expect(page.getByTestId("operator")).toContainText(hall!.name);
});

test("店長の操作は、店長の番号で 1 回だけ通る。押している人は替わらない", async ({ page, guard }) => {
	guard.allow(NETWORK_NOISE);
	const store = await openStore(page, { isSharedDevice: true });
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	await page.getByTestId("operator").click();
	await page.getByRole("dialog").getByRole("button", { name: hall!.name }).click();
	await typePin(page.getByRole("dialog"), pinOf(hall!));
	await expect(page.getByTestId("operator")).toContainText(hall!.name);

	const target = expected(ledger);
	const id = (await target.getAttribute("data-card"))!;
	await target.click();
	await ledger.panel.getByRole("button", { name: "その他" }).click();
	await page.getByRole("menuitem", { name: "誤登録として削除する" }).click();
	const approval = page.getByRole("dialog", { name: "店長の承認が必要です" });
	// 店長は途中から来る。何を許すのかが、窓だけで分かること
	await expect(approval).toContainText("誤登録として削除する");
	await typePin(approval, "000000");
	await expect(approval.getByRole("alert")).toContainText("あと 2回");
	await typePin(approval, pinOf(manager!));
	await expect(approval).toBeHidden();

	await expect(ledger.timeline.locator(`[data-card="${id}"]`)).toHaveCount(0);
	await expect.poll(() => store.received.length).toBe(1);
	expect(store.received[0]).toMatchObject({ command: { action: "delete", id }, actor: { id: hall!.id } });
	await expect(page.getByTestId("operator")).toContainText(hall!.name);
});

test("6 桁を求められたら窓を出し、通ったら同じ操作をそのまま送る", async ({ page, guard }) => {
	guard.allow(NETWORK_NOISE);
	const store = await openStore(page);
	store.needsSecondFactor = true;
	const ledger = new Ledger(page, store.root);
	await ledger.open();
	await expected(ledger).click();
	await ledger.panel.getByRole("button", { name: "着席する", exact: true }).click();
	const factor = page.getByRole("dialog", { name: "二段階認証" });
	const code = factor.getByLabel("6桁のコード");
	await code.fill("000000");
	await factor.getByRole("button", { name: "確認する" }).click();
	await expect(factor).toContainText("コードが正しくありません");
	await code.fill(SECOND_FACTOR_CODE);
	await factor.getByRole("button", { name: "確認する" }).click();
	await expect(factor).toBeHidden();
	await expect.poll(() => store.received.length).toBe(1);
});
