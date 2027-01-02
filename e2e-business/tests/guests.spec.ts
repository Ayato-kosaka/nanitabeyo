import type { Page } from "@playwright/test";
import { expectAccessible, expectTidy } from "../support/checks";
import { duplicateCase, GUEST_ID, LONG_NAME, openGuests, refundCase, type GuestKind } from "../support/guests";
import { detailOf as paymentOf } from "../support/payments";
import { STORE_ID } from "../support/store";
import { expect, NETWORK_NOISE, test } from "../support/test";

/** 顧客・受付管理・お客様への通知文・連携の画面。状態ごとに開いて、はみ出し・押す大きさ・読み上げを見る */
const isShooting = !!process.env.SHOTS;
const root = `/app/${STORE_ID}`;
const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name }).first().click();
/** 顧客の画面の「その他」。スマートフォンでは下の移動にも同じ名前のボタンがあり、画面の内容より先に出る */
const openMore = (page: Page) => page.getByRole("main").getByRole("button", { name: "その他", exact: true }).click();
/** 表はスマホ用の並びも持っていて、片方は隠れている */
const seen = (page: Page, text: string | RegExp) => page.getByText(text).filter({ visible: true }).first();
async function inspect(page: Page, project: string, shot: string) {
	await page.evaluate(() => document.fonts.ready);
	if (isShooting) {
		await page.screenshot({ path: `shots/${shot}/${project}.png`, animations: "disabled", fullPage: true });
	}
	await expectTidy(page);
	await expectAccessible(page);
}

type State = GuestKind | "error" | "offline" | "forbidden";
const ERROR = "システムの障害のため";
const OFFLINE = "インターネットに接続されていません";
const FORBIDDEN = /権限/;
const SCREENS: readonly { name: string; path: string; see: Partial<Record<State, string | RegExp>> }[] = [
	{
		name: "inbox",
		path: "/inbox",
		see: {
			many: "承認待ちの予約",
			one: "新しい予約",
			empty: "要対応の項目はありません",
			error: ERROR,
			offline: /オフラインです/,
			forbidden: FORBIDDEN,
		},
	},
	{
		name: "guests",
		path: "/guests",
		see: {
			many: LONG_NAME,
			one: "鈴木 花",
			empty: "登録済みの顧客はありません",
			error: ERROR,
			offline: OFFLINE,
			forbidden: FORBIDDEN,
		},
	},
	{
		name: "guests-duplicate",
		path: "/guests?filter=duplicate",
		see: { many: "同じ方の可能性が高い", empty: "重複の可能性がある顧客はありません", error: ERROR },
	},
	{
		name: "guest-detail",
		path: `/guests/${GUEST_ID}`,
		see: {
			many: "同じ方の可能性がある顧客",
			one: "来店履歴と予約はありません",
			empty: "該当する顧客はありません",
			error: ERROR,
			forbidden: FORBIDDEN,
		},
	},
	{
		name: "messages",
		path: "/settings/messages",
		see: { many: "編集済み", one: "プレビュー", error: ERROR, forbidden: FORBIDDEN },
	},
	{
		name: "messages-sending",
		path: "/settings/messages?show=sending",
		see: { many: "返信先のメールアドレス" },
	},
	{
		name: "messages-broadcast",
		path: "/settings/messages?show=broadcast",
		see: { many: "顧客タグ「記念日」", empty: "下書きはありません" },
	},
	{
		name: "messages-broadcast-draft",
		path: "/settings/messages?show=broadcast&draft=00000000-0000-4000-8000-000000000950",
		see: { many: "受信の同意なし", one: "送信に必要な店舗の情報が不足しています" },
	},
	{
		name: "messages-log",
		path: "/settings/messages?show=log",
		see: { many: "送信失敗", empty: "送信履歴はありません" },
	},
	{
		name: "integrations",
		path: "/settings/integrations",
		see: {
			many: "グルメサイトと通信できません",
			one: "連携中",
			empty: "連携しているグルメサイトはありません",
			error: ERROR,
			forbidden: FORBIDDEN,
		},
	},
];
for (const screen of SCREENS) {
	for (const [key, text] of Object.entries(screen.see)) {
		const state = key as State;
		// 暗い画面は、中身がいちばん多い状態で見れば足りる
		for (const theme of state === "many" ? (["light", "dark"] as const) : (["light"] as const)) {
			test(`${screen.name} / ${state} / ${theme}`, async ({ page, context, guard }, info) => {
				if (["error", "offline"].includes(state) || (screen.name === "guest-detail" && state === "empty")) {
					guard.allow(NETWORK_NOISE);
				}
				const { store } = await openGuests(page, {
					kind: state === "one" || state === "empty" ? state : "many",
					permissions: state === "forbidden" ? [] : undefined,
					isBroken: state === "error",
					theme,
				});
				await page.goto(root + screen.path);
				if (state === "offline") {
					await expect(seen(page, screen.see.many!)).toBeVisible();
					store.isCut = true;
					await context.setOffline(true);
				}
				await expect(seen(page, text)).toBeVisible({ timeout: 20_000 });
				await inspect(page, info.project.name, `${screen.name}-${state}${theme === "dark" ? "-dark" : ""}`);
			});
		}
	}
}

test("顧客を登録する: 名前が空なら止め、番号は国番号つきで送る", async ({ page }, info) => {
	const { sent } = await openGuests(page, { kind: "many" });
	await page.goto(`${root}/guests`);
	await press(page, "顧客を登録する");
	await press(page, "保存する");
	await expect(page.getByText("お名前を入力してください")).toBeVisible();
	await page.getByRole("dialog").getByLabel("お名前").fill("見本 太郎");
	await page.getByLabel(/^電話番号/).fill("090-0000-0001");
	await press(page, "えび");
	await inspect(page, info.project.name, "guests-add");
	await press(page, "保存する");
	await expect(page.getByText("見本 太郎 様を登録しました")).toHaveCount(0);
	await expect
		.poll(() => sent.at(-1))
		.toMatchObject({
			method: "POST",
			path: "/guests",
			body: { name: "見本 太郎", phoneE164: "+819000000001", allergies: ["えび"] },
		});
});

test("顧客を編集する: 連絡先は表示した人だけが変えられ、先に変更されていたら知らせる", async ({
	page,
	guard,
}, info) => {
	guard.allow(NETWORK_NOISE);
	const { sent } = await openGuests(page, {
		kind: "many",
		answer: ({ method }) => (method === "PATCH" ? { status: 409, code: "EDITED_BY_OTHERS" } : undefined),
	});
	await page.goto(`${root}/guests/${GUEST_ID}`);
	await press(page, "編集する");
	await expect(page.getByLabel(/^電話番号/)).toHaveCount(0);
	await page.getByRole("dialog").getByRole("button", { name: "連絡先を編集する" }).click();
	await expect(page.getByLabel(/^電話番号/)).toHaveValue("090-0000-4001");
	await page.getByLabel("顧客メモ").fill("静かな席を希望");
	await press(page, "保存する");
	await expect(page.getByText("ほかの担当者が先に変更しました")).toBeVisible();
	// 触っていない項目は送らない
	expect(sent.at(-1)).toMatchObject({ body: { lockNo: 1, note: "静かな席を希望" } });
	expect(Object.keys(sent.at(-1)!.body as object)).toEqual(["lockNo", "note"]);
	await inspect(page, info.project.name, "guest-edit");
});

test("統合・受付の停止・個人情報の削除は、内容を確かめてから進む", async ({ page }, info) => {
	const { sent } = await openGuests(page, { kind: "many" });
	await page.goto(`${root}/guests/${GUEST_ID}`);
	await page.getByRole("button", { name: "統合する" }).click();
	await inspect(page, info.project.name, "guest-merge");
	await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "統合する" }).click();
	await expect.poll(() => sent.at(-1)?.path).toBe(`/guests/${GUEST_ID}/merge`);

	await openMore(page);
	await page.getByRole("menuitem", { name: "予約の受付を停止する" }).click();
	await press(page, "停止する");
	await expect(page.getByText("理由を入力してください")).toBeVisible();
	await inspect(page, info.project.name, "guest-block");
	await page.getByLabel("理由").fill("無断キャンセルが続いたため");
	await press(page, "停止する");
	await expect.poll(() => sent.at(-1)?.body).toEqual({ isBlocked: true, reason: "無断キャンセルが続いたため" });

	await openMore(page);
	await page.getByRole("menuitem", { name: "個人情報を削除する" }).click();
	await press(page, "削除する");
	await expect(page.getByText("お名前が一致しません。表示されているお名前を入力してください。")).toBeVisible();
	await inspect(page, info.project.name, "guest-erase");
});

test("文面を編集する: 必須の項目を消すと保存できず、プレビューがその場で変わる", async ({ page }, info) => {
	const { sent } = await openGuests(page, { kind: "one" });
	await page.goto(`${root}/settings/messages`);
	const body = page.getByLabel("本文");
	await body.fill("ご来店をお待ちしております。");
	await press(page, /保存/);
	await expect(page.getByText("「確認ページ」は必須です。差し込み項目から追加してください。")).toBeVisible();
	await inspect(page, info.project.name, "messages-problem");
	await page.getByRole("group", { name: "差し込み項目" }).getByRole("button", { name: "確認ページ" }).click();
	await press(page, /保存/);
	await expect
		.poll(() => sent.at(-1))
		.toMatchObject({
			method: "PUT",
			path: "/messages/templates/confirmed/email/ja",
			body: { body: "ご来店をお待ちしております。{確認ページ}" },
		});
});

test("メールの文面: 指定したメールアドレスへテスト送信する", async ({ page }, info) => {
	const { sent } = await openGuests(page, { kind: "one" });
	await page.goto(`${root}/settings/messages`);
	// 見本の URL は、実際の通知と同じ長さになる
	await expect(page.getByText("/m/m00000000000")).toBeVisible();
	await inspect(page, info.project.name, "messages-test-email");
	expect(sent).toEqual([]);
	await page.getByLabel("テスト送信の宛先").fill("hanako@example.com");
	await press(page, "テスト送信する");
	await expect.poll(() => sent.at(-1)).toMatchObject({ path: "/messages/test", body: { to: "hanako@example.com" } });
	await expect(page.getByText("hanako@example.comへの送信を記録しました")).toBeVisible();
});

test("送信履歴: 未達だけに絞り、1 件を開き、宛先を修正して再送信する", async ({ page }, info) => {
	const { sent } = await openGuests(page, { kind: "many" });
	await page.goto(`${root}/settings/messages?show=log`);
	await page.getByRole("radio", { name: "未達・未送信" }).click();
	await expect(page.getByText("到達", { exact: true })).toHaveCount(0);
	await page
		.getByRole("button", { name: /^予約の変更/ })
		.first()
		.click();
	await expect(page.getByRole("dialog")).toBeVisible();
	await inspect(page, info.project.name, "messages-record");
	await page.getByRole("dialog").getByRole("button", { name: "再送信する" }).click();
	const dialog = page.getByRole("dialog", { name: "宛先を修正して再送信する" });
	await dialog.getByLabel("メールアドレス").fill("hanako.new@example.com");
	await dialog.getByRole("button", { name: "再送信する" }).click();
	await expect
		.poll(() => sent.at(-1))
		.toMatchObject({
			path: "/messages/send",
			body: { contact: { email: "hanako.new@example.com" } },
		});
});

test("受付管理: 未達の案件に必要な対応を表示し、宛先を修正して実際に再送信すると対応済みになる", async ({
	page,
}, info) => {
	const { store, sent } = await openGuests(page, { kind: "many" });
	const isResolved = () => store.received.some(({ command }) => command.type === "inbox.resolve");
	await page.goto(`${root}/inbox`);
	const row = page.getByRole("listitem").filter({ hasText: "通知の未達" }).first();
	await expect(row).toContainText("電話で連絡するか、宛先を修正して再送信してください。");
	await expect(row.getByRole("button", { name: "電話する" })).toBeVisible();
	await row.getByRole("button", { name: "宛先を修正して再送信する" }).click();
	const dialog = page.getByRole("dialog", { name: "宛先を修正して再送信する" });
	await dialog.getByLabel("メールアドレス").fill("hanako");
	await dialog.getByRole("button", { name: "再送信する" }).click();
	await expect(dialog.getByText("メールアドレスの形式が正しくありません")).toBeVisible();
	await inspect(page, info.project.name, "inbox-resend");
	expect(sent).toEqual([]);
	await dialog.getByLabel("メールアドレス").fill("hanako.new@example.com");
	await dialog.getByRole("button", { name: "再送信する" }).click();
	await expect
		.poll(() => sent.at(-1))
		.toMatchObject({ path: "/messages/send", body: { contact: { email: "hanako.new@example.com" } } });
	// 実際には送信されない間は、電話での連絡がまだ必要なので、対応済みにしない
	await expect(page.getByText("通知を記録しました（お試しのため、実際には送信されません）")).toBeVisible();
	expect(isResolved()).toBe(false);

	store.messages.settings = { ...store.messages.settings, isPractice: false };
	await row.getByRole("button", { name: "宛先を修正して再送信する" }).click();
	await dialog.getByRole("button", { name: "再送信する" }).click();
	await expect(page.getByText("通知を送信しました。結果は予約の画面で確認できます")).toBeVisible();
	await expect.poll(isResolved).toBe(true);
});

test("受付管理: メールアドレスが無いお客様への連絡は、未達と表示せず、電話する操作を主にする（#2267）", async ({
	page,
}, info) => {
	await openGuests(page, { kind: "many" });
	await page.goto(`${root}/inbox`);
	const row = page.getByRole("listitem").filter({ hasText: "電話での連絡" }).first();
	await expect(row).toContainText("「予約のキャンセル」を、お電話でお客様にお伝えください。");
	await expect(row).toContainText("メールアドレスの登録がないため、メールは送信していません。");
	await expect(row).not.toContainText("未達");
	await expect(row.getByRole("button", { name: "電話する" })).toBeVisible();
	await expect(row.getByRole("button", { name: "宛先を修正して再送信する" })).toHaveCount(0);
	await inspect(page, info.project.name, "inbox-call");
	// 押した先で登録するものが分かる名前にする
	await row.getByRole("button", { name: "メールアドレスを登録して送信する" }).click();
	await expect(page.getByRole("dialog", { name: "メールアドレスを登録して送信する" })).toBeVisible();
});

test("受付管理: 重複した予約をまとめる前にほかの担当者が変更していたら、まとめずに再確認を求める（#2393）", async ({
	page,
	guard,
}, info) => {
	guard.allow(NETWORK_NOISE);
	let isEdited = true;
	const { sent } = await openGuests(page, {
		kind: "many",
		answer: ({ path }) => (path.endsWith("/merge") && isEdited ? { status: 409, code: "EDITED_BY_OTHERS" } : undefined),
	});
	await page.goto(`${root}/inbox`);
	await press(page, "1件に統合する");
	const dialog = page.getByRole("dialog");
	await dialog.getByRole("button", { name: "統合する" }).click();
	await expect(seen(page, "ほかの担当者が先に変更しました。最新の内容を表示しています")).toBeVisible();
	await expect(seen(page, "予約を1件に統合しました")).toHaveCount(0);
	await inspect(page, info.project.name, "inbox-merge");
	// 窓は開いたままで、確認した後にそのまま送り直せる
	isEdited = false;
	await dialog.getByRole("button", { name: "統合する" }).click();
	await expect(seen(page, "予約を1件に統合しました")).toBeVisible();
	await expect(dialog).toHaveCount(0);
	expect(sent.filter(({ path }) => path.endsWith("/merge"))).toHaveLength(2);
});

test("受付管理: 重複した予約の統合で、両方の予約のコースと、残すコースを確認できる（#2405）", async ({
	page,
}, info) => {
	const both = duplicateCase("季節のおまかせコース", "記念日のコース（乾杯のお飲み物・デザートのプレート付き）");
	const { sent } = await openGuests(page, { kind: "many", ...both });
	await page.goto(`${root}/inbox`);
	await press(page, "1件に統合する");
	const dialog = page.getByRole("dialog");
	const web = dialog.getByRole("radio", { name: /WEB01/ });
	const phone = dialog.getByRole("radio", { name: /PHN01/ });
	await expect(web).toBeChecked();
	await expect(dialog).toContainText("コース: 季節のおまかせコース");
	await expect(dialog).toContainText("コース: 記念日のコース（乾杯のお飲み物・デザートのプレート付き）");
	await expect(dialog).toContainText(
		"コースは、残す予約の「記念日のコース（乾杯のお飲み物・デザートのプレート付き）」を使用します。もう一方の予約の「季節のおまかせコース」は引き継ぎません。",
	);
	await inspect(page, info.project.name, "inbox-merge-courses");
	await phone.click();
	await expect(dialog).toContainText("コースは、残す予約の「季節のおまかせコース」を使用します。");
	await dialog.getByRole("button", { name: "統合する" }).click();
	await expect(dialog).toHaveCount(0);
	// 画面に表示していた版を一緒に送る
	expect(sent.find(({ path }) => path.endsWith("/merge"))?.body).toMatchObject({
		keepId: both.phone.id,
		keepLockNo: both.phone.lockNo,
		dropId: both.web.id,
		dropLockNo: both.web.lockNo,
	});
});

test("受付管理: 残す予約にコースが無ければ、もう一方のコースを引き継ぐと伝える（#2405）", async ({ page }, info) => {
	await openGuests(page, { kind: "many", ...duplicateCase("季節のおまかせコース", null) });
	await page.goto(`${root}/inbox`);
	await press(page, "1件に統合する");
	const dialog = page.getByRole("dialog");
	const moved = "残す予約にコースの登録がないため、もう一方の予約の「季節のおまかせコース」を引き継ぎます。";
	await expect(dialog).toContainText(moved);
	await inspect(page, info.project.name, "inbox-merge-course-moved");
	// コースのある予約を残すときは、引き継ぐものが無い
	await dialog.getByRole("radio", { name: /PHN01/ }).click();
	await expect(dialog).not.toContainText(moved);
});

test("受付管理: 店舗の都合でキャンセルになった予約の、キャンセル料の返金の要否を案内し、予約の返金を開ける（#2393）", async ({
	page,
}, info) => {
	const { reservation, ledger, inbox } = refundCase();
	const fee = { ...paymentOf().main!, id: reservation.id, purpose: "cancellation_fee", status: "succeeded" } as const;
	const { store } = await openGuests(page, { kind: "many", ledger, inbox });
	await page.route(/\/reservations\/[^/]+\/payment$/, (route) =>
		route.fulfill({
			json: {
				success: true,
				data: paymentOf({
					reservationId: reservation.id,
					reservationStatus: "cancelled",
					paymentStatus: "fee_paid",
					fee: null,
					feePayment: { ...fee, amountMinor: 12_000, capturedMinor: 12_000 },
					actions: { charge: null, waive: false, refund: { maxMinor: 12_000 }, link: null },
				}),
			},
		}),
	);
	await page.goto(`${root}/inbox`);
	const row = page.getByRole("listitem").filter({ hasText: "キャンセル料を受け取った予約" });
	await expect(row).toContainText(
		"キャンセル料を受け取った予約が、店舗の都合のキャンセル、または確定に変更されています。予約の詳細で、返金の要否を判断してください。",
	);
	// 一覧の読み直しと重なると、移動する先の行が作り直される
	await expect(() => row.getByRole("button", { name: "確認済みにする" }).scrollIntoViewIfNeeded()).toPass();
	await inspect(page, info.project.name, "inbox-refund");
	await row.getByRole("link", { name: "予約を開く" }).click();
	const refund = page.getByRole("button", { name: "返金する" });
	await expect(refund).toBeVisible();
	await refund.scrollIntoViewIfNeeded();
	await inspect(page, info.project.name, "inbox-refund-detail");

	// 返金しないと決めたら、確認済みにして閉じる
	await page.goto(`${root}/inbox`);
	await row.getByRole("button", { name: "確認済みにする" }).click();
	await expect.poll(() => store.received.map(({ command }) => command.type)).toEqual(["inbox.resolve"]);
});

test("お試しのグルメサイト: 予約を登録すると、内容がそのまま届く", async ({ page }, info) => {
	const { sent } = await openGuests(page, { kind: "one" });
	await page.goto(`${root}/settings/integrations`);
	await press(page, "予約を登録する");
	await inspect(page, info.project.name, "integrations-book");
	await press(page, "予約する");
	await expect
		.poll(() => sent.at(-1))
		.toMatchObject({
			path: "/channels/practice-site",
			body: { type: "book", partySize: 2, guestName: "見本 太郎", isSentTwice: false },
		});
	await expect(page.getByText("グルメサイトから予約を受信しました")).toBeVisible();
});

test("受付管理: 本日以外の予約の通知も、予約を開かずに確認済みにできる", async ({ page }) => {
	const { store } = await openGuests(page, { kind: "many" });
	await page.goto(`${root}/inbox`);
	const seenButton = page.getByRole("button", { name: "確認済みにする", exact: true });
	await page.getByRole("listitem").filter({ hasText: "12/25", has: seenButton }).locator(seenButton).click();
	await expect.poll(() => store.received.map(({ command }) => command.type)).toEqual(["inbox.resolve"]);
	await expect(page.getByText("台帳を読み込んでいます")).toHaveCount(0);
});

test("受付管理: 承認待ちには答えるボタンが出て、新着はまとめて確認済みにできる", async ({ page }, info) => {
	const { store } = await openGuests(page, { kind: "many" });
	await page.goto(`${root}/inbox`);
	await expect(page.getByRole("button", { name: "承認する" })).toHaveCount(1);
	await page.getByRole("button", { name: "その他" }).first().click();
	await inspect(page, info.project.name, "inbox-menu");
	await page.keyboard.press("Escape");
	await press(page, /^\d+件を確認済みにする$/);
	await expect.poll(() => store.received.length).toBeGreaterThan(3);
	expect(new Set(store.received.map(({ command }) => command.type))).toEqual(new Set(["inbox.resolve"]));
	await expect(page.getByRole("button", { name: "元に戻す" })).toBeVisible();
});

test("重複の可能性: 選んだ人を、来店の多い人へ順に統合する", async ({ page }, info) => {
	const { sent } = await openGuests(page, { kind: "many" });
	await page.goto(`${root}/guests?filter=duplicate`);
	await expect(page.getByRole("button", { name: "選択した顧客を統合する" })).toHaveCount(3);
	// 名前の違う組は、だれも選ばれていない
	await expect(page.getByRole("button", { name: "選択した顧客を統合する" }).nth(1)).toBeDisabled();
	await press(page, "選択した顧客を統合する");
	await inspect(page, info.project.name, "guests-duplicate-confirm");
	await page.getByRole("alertdialog").getByRole("button", { name: "統合する" }).click();
	await expect.poll(() => sent.at(-1)).toMatchObject({ method: "POST", path: `/guests/${GUEST_ID}/merge` });
	await expect(page.getByText("2名を 清水 由美 様に統合しました")).toBeVisible();
});

test("削除の依頼とお知らせの停止を、申し出の方法と一緒に記録する", async ({ page }, info) => {
	const { sent } = await openGuests(page, { kind: "one" });
	await page.goto(`${root}/guests/${GUEST_ID}`);
	await openMore(page);
	await page.getByRole("menuitem", { name: "削除の依頼を受け付ける" }).click();
	await inspect(page, info.project.name, "guest-erase-request");
	await page.getByRole("radio", { name: "メール" }).click();
	await press(page, "依頼を登録する");
	await expect
		.poll(() => sent.at(-1))
		.toMatchObject({ method: "PUT", path: `/guests/${GUEST_ID}/erase-request`, body: { via: "email" } });
	await press(page, "変更する");
	await inspect(page, info.project.name, "guest-marketing");
	await press(page, "同意を記録する");
	await expect
		.poll(() => sent.at(-1))
		.toMatchObject({ path: `/guests/${GUEST_ID}/marketing`, body: { isGranted: true, via: "in_store" } });
});

test("一斉送信の下書き: 件名が空なら止め、送信先と一緒に保存する。送る操作は無い", async ({ page }) => {
	const { sent } = await openGuests(page, { kind: "many" });
	await page.goto(`${root}/settings/messages?show=broadcast`);
	await press(page, "下書きを作成する");
	await page.getByLabel("本文").fill("新しいコースをご用意しました。");
	await press(page, "下書きを保存する");
	await expect(page.getByText("件名を入力してください")).toBeVisible();
	await page.getByLabel("件名").fill("新しいコースのご案内");
	await page.getByLabel("送信先").selectOption("tag");
	await press(page, "下書きを保存する");
	await expect
		.poll(() => sent.at(-1))
		.toMatchObject({
			method: "PUT",
			body: { audience: "tag", tag: "記念日", subject: "新しいコースのご案内", body: "新しいコースをご用意しました。" },
		});
	await expect(page.getByRole("button", { name: /^送信する/ })).toHaveCount(0);
});

test("連携: 照合の不一致から予約を開け、対応表を変更できる", async ({ page }) => {
	const { sent } = await openGuests(page, { kind: "many" });
	await page.goto(`${root}/settings/integrations`);
	await expect(page.getByRole("link", { name: "予約を開く" }).first()).toHaveAttribute("href", /date=2026-12-24/);
	await page.getByLabel(/窓側のソファ席/).selectOption({ label: "個室" });
	await expect
		.poll(() => sent.at(-1))
		.toMatchObject({ method: "PUT", path: "/channels/site-controller/mappings/00000000-0000-4000-8000-000000000871" });
	await press(page, "照合する");
	await expect.poll(() => sent.at(-1)?.path).toBe("/channels/site-controller/check");
});
