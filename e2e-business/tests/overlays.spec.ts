import type { Page, TestInfo } from "@playwright/test";
import { expectAccessible, expectTidy } from "../support/checks";
import { Ledger } from "../support/ledger";
import { openStore, ROSTER } from "../support/store";
import { test } from "../support/test";

/** 台帳の上に開くもの（入れる・詳細・卓を選ぶ・そのほか・だれ？）。開いた状態でも、押せて読めること */
const isShooting = !!process.env.SHOTS;

for (const theme of ["light", "dark"] as const) {
	test(`台帳の上に開くもの（${theme === "light" ? "明るい" : "暗い"}）`, async ({ page }, info) => {
		test.slow();
		const store = await openStore(page, { isSharedDevice: true, theme });
		const ledger = new Ledger(page, store.root);
		const look = (name: string) => check(page, info, `${name}${theme === "dark" ? "-dark" : ""}`);

		await ledger.open("?new=1");
		const form = page.getByRole("dialog", { name: "予約を登録する" });
		await form.getByLabel("お名前").fill("西園寺 ヴィクトリア 麻里子");
		await look("form");
		await page.keyboard.press("Escape");

		await ledger.select("Emily");
		await look("panel");
		await ledger.panel.getByRole("button", { name: "そのほか" }).click();
		await look("menu");
		await page.keyboard.press("Escape");
		await ledger.panel.getByRole("button", { name: "卓を変更する" }).click();
		await page.getByRole("dialog", { name: /卓を選択/ }).waitFor();
		await look("picker");
		await page.keyboard.press("Escape");

		await ledger.closePanel();
		await page.getByTestId("operator").click();
		await look("staff");
		await page.getByRole("button", { name: ROSTER[0]!.name }).click();
		await look("pin");
	});
}

async function check(page: Page, info: TestInfo, name: string): Promise<void> {
	await test.step(name, async () => {
		// 出てくる動きの途中は、色が薄くて読めないことになる
		await page.evaluate(() =>
			Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {}))),
		);
		if (isShooting) await page.screenshot({ path: `shots/overlays/${info.project.name}-${name}.png` });
		await expectTidy(page);
		await expectAccessible(page);
	});
}
