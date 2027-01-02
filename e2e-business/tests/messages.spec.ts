import type { Page } from "@playwright/test";
import type { InboxList } from "@shared/contracts/inbox";
import type { InboxItem, Reservation } from "@shared/domain/ledger/types";
import { expectAccessible, expectTidy } from "../support/checks";
import { toInbox } from "../support/guests";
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
/** 来店前の予約を、来店の早い順に。氏名と電話番号のあるものだけ。`source` が "store_page" の予約にはメールアドレスがある */
const upcoming = (store: FakeStore, source: Reservation["source"]): Reservation[] =>
	Object.values(store.state.reservations)
		.filter(
			(row) =>
				row.status === "confirmed" &&
				row.guestName &&
				row.guestPhoneE164 &&
				row.source === source &&
				row.startMs > store.nowMs() + 10 * 60_000,
		)
		.sort((a, b) => a.startMs - b.startMs);
const sectionOf = (page: Page) =>
	page.locator("section").filter({ has: page.getByRole("heading", { name: "お客様への通知" }) });
const openDetail = (page: Page, store: FakeStore, row: Reservation) =>
	page.goto(`${store.root}/reservations/${row.id}?date=${TODAY}`);

test("予約の詳細: 通知の種類・日時・結果を表示し、未達なら宛先を修正して再送信できる", async ({ page }, info) => {
	const store = await openStore(page);
	const row = upcoming(store, "store_page")[0]!;
	store.messages.records = [
		record(3, row, { kind: "reminder", status: "bounced", error: "address_unknown" }),
		record(30, row, { kind: "confirmed", status: "delivered" }),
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
	await dialog.getByLabel("メールアドレス").fill("hanako.new@example.com");
	await inspect(page, info.project.name, "reservation-resend");
	await dialog.getByRole("button", { name: "再送信する" }).click();
	await expect(dialog).toHaveCount(0);
	expect(store.messages.sent).toEqual([
		{
			reservationId: row.id,
			requestId: expect.any(String),
			kind: "reminder",
			contact: { email: "hanako.new@example.com" },
		},
	]);
	// 再送信の記録が先頭に加わり、未達の案内は消える
	await expect(items).toHaveCount(3);
	await expect(section).not.toContainText("お客様に未達です");
	await expect(section.getByRole("button", { name: "電話する" })).toHaveCount(0);
});

test("メールアドレスが無いお客様: 通知を送信せず、予約の詳細に電話での連絡を案内する", async ({ page }, info) => {
	const store = await openStore(page);
	const row = upcoming(store, "phone")[0]!;
	expect(row.guestEmail).toBeNull();
	const unsent = {
		status: "skipped",
		error: "no_contact",
		recipient: null,
		subject: null,
		body: null,
		sentMs: null,
	} as const;
	store.messages.records = [
		record(3, row, { ...unsent, kind: "reminder" }),
		record(30, row, { ...unsent, kind: "confirmed" }),
	];
	await openDetail(page, store, row);
	const section = sectionOf(page);
	await expect(section).toContainText("メールアドレスの登録がありません。お電話でご連絡ください。");
	await expect(section.getByRole("button", { name: "電話する" })).toBeVisible();
	await expect(section).not.toContainText("未達");
	await expect(section).toContainText("回答なし");
	const items = page.getByTestId("reservation-messages").getByRole("listitem");
	await expect(items).toHaveCount(2);
	await expect(items.first()).toContainText("未送信");
	await inspect(page, info.project.name, "reservation-messages-no-email");
	expect(store.messages.sent).toEqual([]);

	// メールアドレスを確認できた場合は、登録して送信できる
	await section.getByRole("button", { name: "メールアドレスを登録して送信する" }).click();
	const dialog = page.getByRole("dialog", { name: "メールアドレスを登録して送信する" });
	await dialog.getByRole("button", { name: "送信する" }).click();
	await expect(dialog.getByText("メールアドレスの形式が正しくありません")).toBeVisible();
	expect(store.messages.sent).toEqual([]);
	await dialog.getByLabel("メールアドレス").fill("hanako@example.com");
	await dialog.getByRole("button", { name: "送信する" }).click();
	await expect(dialog).toHaveCount(0);
	await expect(section).not.toContainText("お電話でご連絡ください");
});

test("来店前の確認: 詳細と予約の一覧に、確認済み・回答なしを表示する", async ({ page }, info) => {
	const store = await openStore(page);
	const [answered, waiting] = upcoming(store, "store_page") as [Reservation, Reservation];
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

test("予約の登録: 登録の前に、通知を送信しないことと、電話での連絡が必要なことを表示する", async ({ page }, info) => {
	const store = await openStore(page);
	await page.goto(`${store.root}/reservations/new?date=2026-12-26`);
	const notice = page.getByTestId("booking-notice");
	const text = "お客様への通知: 送信しません。メールアドレスの登録がないため、お電話でご連絡ください。";
	await expect(notice).toHaveText(text);
	await page.getByLabel("電話番号").fill("090-0000-0009");
	await expect(notice).toHaveText(text);
	await inspect(page, info.project.name, "reservation-new-notice");

	// 任意のメールアドレスを入力すると、送信する宛先に変わる
	const email = page.getByLabel(/^メールアドレス/);
	await page.getByLabel(/^お名前/).fill("見本 花子");
	await email.fill("hanako");
	await page.getByRole("button", { name: "予約を登録する" }).click();
	await expect(page.getByText("メールアドレスの形式が正しくありません。例: name@example.com")).toBeVisible();
	// 入力した後に «登録がない» とは表示しない
	await expect(notice).toHaveText("お客様への通知: メールアドレスの形式を確認してください。");
	expect(store.received).toEqual([]);
	await email.fill("hanako@example.com");
	await expect(notice).toHaveText("お客様への通知: hanako@example.com にメールで送信します。");
	await inspect(page, info.project.name, "reservation-new-email");
	await page.getByRole("button", { name: "予約を登録する" }).click();
	await expect
		.poll(() => store.received[0]?.command)
		.toMatchObject({
			type: "reservation.create",
			source: "phone",
			details: { guestEmail: "hanako@example.com", guestPhoneE164: "+819000000009" },
		});
});

test("予約の変更: メールアドレスを追加でき、保存の前に通知の有無と宛先を表示する（#2267）", async ({ page }, info) => {
	const store = await openStore(page);
	const row = upcoming(store, "phone")[0]!;
	await openDetail(page, store, row);
	await page.getByRole("button", { name: "変更する", exact: true }).click();
	const notice = page.getByTestId("edit-notice");
	const email = page.getByLabel("メールアドレス");
	const section = sectionOf(page);
	await expect(section).toContainText("お電話でご連絡ください");
	const partySize = row.partySize + 1;
	await page.getByRole("button", { name: `${partySize}名`, exact: true }).click();
	await expect(notice).toHaveText(
		"お客様への通知: 送信しません。メールアドレスの登録がないため、お電話でご連絡ください。",
	);
	await email.fill("hanako@example.com");
	await expect(notice).toHaveText("お客様への通知: hanako@example.com にメールで送信します。");
	// 下の 1 行と食い違わないように、電話での連絡の案内を取り下げる
	await expect(section).not.toContainText("お電話でご連絡ください");
	await expect(section).toContainText("変更を保存すると、予約の変更・キャンセルをメールで通知します。");
	await inspect(page, info.project.name, "reservation-edit-email");
	await page.getByRole("button", { name: `${row.partySize}名`, exact: true }).click();
	await expect(notice).toHaveText("お客様への通知: 送信しません（日時・人数・コースの変更がないため）");
	await page.getByRole("button", { name: `${partySize}名`, exact: true }).click();
	await page.getByRole("button", { name: "変更を保存する" }).click();
	await expect
		.poll(() => store.received[0]?.command)
		.toMatchObject({
			type: "reservation.update",
			id: row.id,
			changes: { partySize, guestEmail: "hanako@example.com" },
		});
	await expect(page.getByText("hanako@example.com").first()).toBeVisible();
	await expect(section).not.toContainText("お電話でご連絡ください");
	await expect(section).not.toContainText("変更を保存すると");
});

test("アプリの予約: アプリ内で通知済みと表示し、電話での連絡を案内しない（#2267）", async ({ page }, info) => {
	const store = await openStore(page);
	const booked = upcoming(store, "store_page")[0]!;
	const row = { ...booked, guestEmail: null };
	store.state = { ...store.state, reservations: { ...store.state.reservations, [row.id]: row } };
	const inApp = { status: "skipped", error: "no_contact", recipient: null, sentMs: null, isToldInApp: true } as const;
	store.messages.appReservations.add(row.id);
	store.messages.records = [
		record(3, row, { ...inApp, kind: "changed", isPractice: false }),
		record(30, row, { ...inApp, kind: "confirmed", isPractice: false }),
	];
	await openDetail(page, store, row);
	const section = sectionOf(page);
	const items = page.getByTestId("reservation-messages").getByRole("listitem");
	await expect(items).toHaveCount(2);
	await expect(items.first()).toContainText("アプリ内で通知済み");
	await expect(items.first()).not.toContainText("未送信");
	await expect(section).toContainText("このお客様には、アプリ内で通知します。メールアドレスの登録はありません。");
	await expect(section).not.toContainText("お電話でご連絡ください");
	await expect(section).not.toContainText("電話で連絡");
	// 急ぎの連絡のための電話は、控えめに置く
	await expect(section.getByRole("link", { name: "電話する" })).toHaveAttribute("href", /^tel:/);
	await expect(section.getByRole("button", { name: "メールアドレスを登録して送信する" })).toBeVisible();
	await inspect(page, info.project.name, "reservation-messages-in-app");
	await page.goto(`${store.root}/settings/messages?show=log`);
	await expect(page.getByText("アプリ内で通知済み").filter({ visible: true }).first()).toBeVisible();
	// 店舗の対応が要らないため、「未達・未送信」には表示しない
	await page.getByRole("radio", { name: "未達・未送信" }).click();
	await expect(page.getByText("アプリ内で通知済み")).toHaveCount(0);
});

test("アプリの予約: 通知の記録がまだ無くても、変更の前にアプリ内で通知することを表示する（#2267）", async ({
	page,
}) => {
	const store = await openStore(page);
	const [inApp, onPage] = upcoming(store, "store_page").map((one) => ({ ...one, guestEmail: null })) as [
		Reservation,
		Reservation,
	];
	store.state = {
		...store.state,
		reservations: { ...store.state.reservations, [inApp.id]: inApp, [onPage.id]: onPage },
	};
	store.messages.records = [];
	store.messages.appReservations.add(inApp.id);
	for (const [row, notice] of [
		[inApp, "お客様への通知: アプリ内で通知します。"],
		[onPage, "お客様への通知: 送信しません。メールアドレスの登録がないため、お電話でご連絡ください。"],
	] as const) {
		await openDetail(page, store, row);
		await page.getByRole("button", { name: "変更する", exact: true }).click();
		await page.getByRole("button", { name: `${row.partySize + 1}名`, exact: true }).click();
		await expect(page.getByTestId("edit-notice")).toHaveText(notice);
	}
});

test("アプリの予約: メールが未達のときは、アプリ内で通知済みと表示し、宛先の修正だけを案内する（#2267）", async ({
	page,
}, info) => {
	const store = await openStore(page);
	const row = upcoming(store, "store_page")[0]!;
	store.messages.appReservations.add(row.id);
	store.messages.records = [
		record(3, row, { kind: "changed", status: "bounced", error: "address_unknown", isToldInApp: true }),
	];
	await openDetail(page, store, row);
	const section = sectionOf(page);
	await expect(section).toContainText("「予約の変更」のメールがお客様に未達です");
	await expect(section).toContainText("アプリ内では通知済みです。宛先を修正して再送信してください。");
	await expect(section).not.toContainText("電話");
	const [item] = await page.getByTestId("reservation-messages").getByRole("listitem").all();
	await expect(item!).toContainText("アプリ内で通知済み");
	await expect(item!).toContainText("宛先が見つかりません");
	await inspect(page, info.project.name, "reservation-messages-in-app-failed");
	await section.getByRole("button", { name: "宛先を修正して再送信する" }).click();
	await expect(page.getByRole("dialog", { name: "宛先を修正して再送信する" })).toBeVisible();
});

test("アプリの予約のメールが未達: 受付管理では再送信を主な操作とし、ホームにも電話の操作を表示しない（#2267）", async ({
	page,
}, info) => {
	const store = await openStore(page);
	const row = upcoming(store, "store_page")[0]!;
	const item: InboxItem = {
		id: "00000000-0000-4000-8000-000000000990",
		kind: "delivery_failed",
		reservationId: row.id,
		payload: { code: "check_contact", messageKind: "changed", reason: "address_unknown" },
		status: "open",
		handledBy: null,
		handledName: null,
		handledMs: null,
		createdMs: store.nowMs() - 60_000,
	};
	store.state = { ...store.state, inbox: { [item.id]: item } };
	const answer: InboxList = {
		items: [{ ...item, assignee: null, reservation: toInbox(row), others: [], waiting: [] }],
		nextCursor: null,
		openCounts: { delivery_failed: 1 },
	};
	await page.route(/\/v1\/.*\/inbox(\?|$)/, (route) => route.fulfill({ json: { success: true, data: answer } }));
	await page.goto(`${store.root}/inbox`);
	const entry = page.getByRole("listitem").filter({ hasText: "通知の未達" }).first();
	await expect(entry).toContainText("「予約の変更」のメールが未達です。");
	await expect(entry).toContainText("未達の理由: 宛先が見つかりません");
	await expect(entry).toContainText("アプリ内では通知済みです。宛先を修正して再送信してください。");
	await expect(entry.getByRole("button", { name: "電話する" })).toHaveCount(0);
	await expect(entry.getByRole("button", { name: "宛先を修正して再送信する" })).toBeVisible();
	await inspect(page, info.project.name, "inbox-in-app-failed");
	await page.goto(store.root);
	await expect(page.getByText("「予約の変更」のメールが未達です。").filter({ visible: true }).first()).toBeVisible();
	await expect(page.getByRole("link", { name: `${row.guestName} 様に電話する` })).toHaveCount(0);
});

test("折り返しの連絡と未達の通知が同じ予約にある場合は、操作と記録を分ける (#2368)", async ({ page }, info) => {
	const store = await openStore(page);
	const row = upcoming(store, "phone").find(({ guestPhoneE164 }) => guestPhoneE164)!;
	const itemOf = (id: string, payload: InboxItem["payload"]): InboxItem => ({
		id,
		kind: "delivery_failed",
		reservationId: row.id,
		payload,
		status: "open",
		handledBy: null,
		handledName: null,
		handledMs: null,
		createdMs: store.nowMs() - 60_000,
	});
	const items = [
		itemOf("00000000-0000-4000-8000-000000000991", { code: "callback" }),
		itemOf("00000000-0000-4000-8000-000000000992", {
			code: "check_contact",
			messageKind: "changed",
			reason: "address_unknown",
		}),
	];
	store.state = { ...store.state, inbox: Object.fromEntries(items.map((item) => [item.id, item])) };
	await page.route(/\/v1\/.*\/inbox(\?|$)/, (route) => {
		const answer: InboxList = {
			items: items
				.filter(({ id }) => store.state.inbox[id]!.status === "open")
				.map((item) => ({ ...item, assignee: null, reservation: toInbox(row), others: [], waiting: [] })),
			nextCursor: null,
			openCounts: { delivery_failed: 2 },
		};
		return route.fulfill({ json: { success: true, data: answer } });
	});
	await page.goto(`${store.root}/inbox`);
	const entry = page.getByRole("listitem").filter({ hasText: "折り返しの連絡をお約束した予約です。" }).first();
	await expect(entry).toContainText("「予約の変更」のメールが未達です。");
	await expect(entry.getByRole("button", { name: "電話する" })).toBeVisible();
	await expect(entry.getByRole("button", { name: "宛先を修正して再送信する" })).toBeVisible();
	await expect(entry.getByRole("button", { name: "確認済みにする" })).toBeVisible();
	await inspect(page, info.project.name, "inbox-callback-and-failed");
	await entry.getByRole("button", { name: "連絡済みにする" }).click();
	await expect.poll(() => items.map(({ id }) => store.state.inbox[id]!.status)).toEqual(["done", "open"]);
	const rest = page.getByRole("listitem").filter({ hasText: "「予約の変更」のメールが未達です。" }).first();
	await expect(rest.getByRole("button", { name: "電話する" })).toHaveCount(0);
	await expect(rest.getByRole("button", { name: "確認済みにする" })).toBeVisible();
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
	const sent = page.getByTestId("reservation-messages").getByRole("listitem").first();
	await expect(sent).toContainText(/メール .*@example\.com/);
	await expect(sent).toContainText("宛先が見つかりません");
	await inspect(page, info.project.name, "demo-reservation-messages");
	await section.getByRole("button", { name: "宛先を修正して再送信する" }).click();
	const dialog = page.getByRole("dialog", { name: "宛先を修正して再送信する" });
	await dialog.getByLabel("メールアドレス").fill("hanako.new@example.com");
	await dialog.getByRole("button", { name: "再送信する" }).click();
	await expect(page.getByText("通知を記録しました（お試しのため、実際には送信されません）")).toBeVisible();
	await expect(section).not.toContainText("お客様に未達です");
	await expect(page.getByTestId("reservation-messages").getByRole("listitem").first()).toContainText("デモ");
	// 再送信した項目は、受付管理で対応済みになる
	await page.getByRole("link", { name: /受付/ }).first().click();
	await expect(page.getByRole("listitem").filter({ hasText: "通知の未達" })).toHaveCount(0);

	await page.goto(`${DEMO}/settings/messages`);
	await page.getByLabel("テスト送信の宛先").fill("hanako@example.com");
	await page.getByRole("button", { name: "テスト送信する" }).first().click();
	await expect(page.getByText("hanako@example.comへの送信を記録しました")).toBeVisible();
	await inspect(page, info.project.name, "demo-messages");
	await page.getByRole("link", { name: "送信履歴" }).click();
	await expect(page.getByRole("button", { name: /^来店前の確認/ }).first()).toBeVisible();
	await inspect(page, info.project.name, "demo-messages-log");
});
