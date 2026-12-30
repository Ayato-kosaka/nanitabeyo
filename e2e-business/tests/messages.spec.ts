import type { Page } from "@playwright/test";
import type { Reservation } from "@shared/domain/ledger/types";
import { expectAccessible, expectTidy } from "../support/checks";
import { record } from "../support/messages";
import { openStore, type FakeStore } from "../support/store";
import { expect, test, TODAY } from "../support/test";

/** 予約の画面での、お客様への通知の結果・再送信・来店前の確認の回答（#2267） */
const DEMO = "/app/demo";
async function inspect(page: Page, project: string, shot: string) {
	await page.evaluate(() => document.fonts.ready);
	if (process.env.SHOTS) {
		await page.screenshot({ path: `shots/${shot}/${project}.png`, animations: "disabled", fullPage: true });
	}
	await expectTidy(page);
	await expectAccessible(page);
}
/** 来店前の予約を、来店の早い順に。氏名と電話番号のあるものだけ */
const upcoming = (store: FakeStore): Reservation[] =>
	Object.values(store.state.reservations)
		.filter(
			(row) =>
				row.status === "confirmed" &&
				row.guestName &&
				row.guestPhoneE164 &&
				row.source === "phone" &&
				row.startMs > store.nowMs() + 10 * 60_000,
		)
		.sort((a, b) => a.startMs - b.startMs);
const sectionOf = (page: Page) =>
	page.locator("section").filter({ has: page.getByRole("heading", { name: "お客様への通知" }) });
const openDetail = (page: Page, store: FakeStore, row: Reservation) =>
	page.goto(`${store.root}/reservations/${row.id}?date=${TODAY}`);

test("予約の詳細: 通知の種類・日時・結果を表示し、未達なら宛先を修正して再送信できる", async ({ page }, info) => {
	const store = await openStore(page);
	const row = upcoming(store)[0]!;
	store.messages.records = [
		record(3, row, {
			kind: "reminder",
			channel: "sms",
			recipient: "+81********00",
			status: "failed",
			error: "unreachable",
		}),
		record(30, row, { kind: "confirmed", channel: "sms", recipient: "+81********00", status: "delivered" }),
	];
	await openDetail(page, store, row);
	const section = sectionOf(page);
	await expect(section).toContainText("「来店前の確認」の通知がお客様に未達です");
	await expect(section).toContainText("電話で連絡するか、宛先を修正して再送信してください。");
	await expect(section).toContainText("回答なし（確認の通知が未達です）");
	const items = page.getByTestId("reservation-messages").getByRole("listitem");
	await expect(items).toHaveCount(2);
	await expect(items.nth(1)).toContainText("予約の確定");
	await expect(items.nth(1)).toContainText("到達");
	await expect(section.getByRole("button", { name: "電話する" })).toBeVisible();
	await inspect(page, info.project.name, "reservation-messages-failed");

	await section.getByRole("button", { name: "宛先を修正して再送信する" }).click();
	const dialog = page.getByRole("dialog", { name: "宛先を修正して再送信する" });
	await dialog.getByLabel("携帯電話番号").fill("090-0000-0009");
	await inspect(page, info.project.name, "reservation-resend");
	await dialog.getByRole("button", { name: "再送信する" }).click();
	await expect(dialog).toHaveCount(0);
	expect(store.messages.sent).toEqual([
		{
			reservationId: row.id,
			requestId: expect.any(String),
			kind: "reminder",
			channel: "sms",
			contact: { phoneE164: "+819000000009" },
		},
	]);
	// 再送信の記録が先頭に加わり、未達の案内は消える
	await expect(items).toHaveCount(3);
	await expect(section).not.toContainText("お客様に未達です");
	await expect(section.getByRole("button", { name: "電話する" })).toHaveCount(0);
});

test("来店前の確認: 詳細と予約の一覧に、確認済み・回答なしを表示する", async ({ page }, info) => {
	const store = await openStore(page);
	const [answered, waiting] = upcoming(store) as [Reservation, Reservation];
	const repliedMs = Date.parse(`${TODAY}T10:00:00+09:00`);
	store.state = {
		...store.state,
		reservations: { ...store.state.reservations, [answered.id]: { ...answered, guestConfirmedMs: repliedMs } },
	};
	store.messages.records = [answered, waiting].map((row, index) =>
		record(8 + index, row, { kind: "reminder", status: "delivered" }),
	);
	await page.goto(`${store.root}/ledger/list?date=${TODAY}`);
	const rowOf = (row: Reservation) => page.locator(`[data-row="${row.id}"]`);
	await expect(rowOf(answered)).toContainText("確認済み");
	await expect(rowOf(waiting)).toContainText("回答なし");
	await inspect(page, info.project.name, "ledger-list-reminder");

	await openDetail(page, store, answered);
	await expect(sectionOf(page)).toContainText(/来店前の確認\s*確認済み（.*10:00）/);
	await openDetail(page, store, waiting);
	await expect(sectionOf(page)).toContainText(/来店前の確認\s*回答なし/);
});

test("予約の登録: 登録の前に、通知の送信の有無と宛先を表示する", async ({ page }, info) => {
	const store = await openStore(page);
	await page.goto(`${store.root}/reservations/new?date=2026-12-26`);
	const notice = page.getByTestId("booking-notice");
	await expect(notice).toHaveText("お客様への通知: 送信しません（電話番号が未入力）");
	await page.getByLabel("電話番号").fill("03-0000-0000");
	await expect(notice).toHaveText("お客様への通知: 送信しません（国内の携帯電話番号ではないため）");
	await page.getByLabel("電話番号").fill("090-0000-0009");
	await expect(notice).toContainText("お客様への通知: 090-0000-0009 への SMS を記録します");
	await inspect(page, info.project.name, "reservation-new-notice");
});

test("見本の台帳: 通知の結果・来店前の確認の回答・再送信を確認できる", async ({ page }, info) => {
	await page.goto(`${DEMO}/ledger/list`);
	await expect(page.getByText("来店前の確認: 確認済み").filter({ visible: true }).first()).toBeVisible();
	await expect(page.getByText("来店前の確認: 回答なし").filter({ visible: true }).first()).toBeVisible();
	await inspect(page, info.project.name, "demo-ledger-list");

	await page.goto(`${DEMO}/inbox`);
	const failed = page.getByRole("listitem").filter({ hasText: "通知の未達" }).first();
	await expect(failed).toContainText("電話で連絡するか、宛先を修正して再送信してください。");
	await inspect(page, info.project.name, "demo-inbox");
	await failed.getByRole("link", { name: "予約を開く" }).click();
	const section = sectionOf(page);
	await expect(section).toContainText("「来店前の確認」の通知がお客様に未達です");
	// 未達の理由は、送信方法と合うものを表示する
	const sent = page.getByTestId("reservation-messages").getByRole("listitem").first();
	await expect(sent).toContainText(/メール .*@example\.com/);
	await expect(sent).toContainText("宛先が見つかりません");
	await inspect(page, info.project.name, "demo-reservation-messages");
	await section.getByRole("button", { name: "宛先を修正して再送信する" }).click();
	const dialog = page.getByRole("dialog", { name: "宛先を修正して再送信する" });
	await dialog.getByRole("radio", { name: "SMS" }).click();
	await dialog.getByLabel("携帯電話番号").fill("090-0000-0009");
	await dialog.getByRole("button", { name: "再送信する" }).click();
	await expect(page.getByText("通知を記録しました（お試しのため、実際には送信されません）")).toBeVisible();
	await expect(section).not.toContainText("お客様に未達です");
	await expect(page.getByTestId("reservation-messages").getByRole("listitem").first()).toContainText("デモ");
	// 再送信した項目は、受付管理で対応済みになる
	await page.getByRole("link", { name: /受付/ }).first().click();
	await expect(page.getByRole("listitem").filter({ hasText: "通知の未達" })).toHaveCount(0);

	await page.goto(`${DEMO}/settings/messages?by=sms`);
	await expect(page.getByText(/^\d+字・SMS \d通/)).toBeVisible();
	await page.getByLabel("テスト送信の宛先").fill("090-0000-0009");
	await page.getByRole("button", { name: "テスト送信する" }).first().click();
	await expect(page.getByText("+819000000009への送信を記録しました")).toBeVisible();
	await inspect(page, info.project.name, "demo-messages");
	await page.getByRole("link", { name: "送信履歴" }).click();
	await expect(page.getByRole("button", { name: /^来店前の確認/ }).first()).toBeVisible();
	await inspect(page, info.project.name, "demo-messages-log");
});
