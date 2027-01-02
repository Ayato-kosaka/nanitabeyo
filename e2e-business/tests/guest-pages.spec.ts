import type { Page } from "@playwright/test";
import { expectAccessible, expectTidy } from "../support/checks";
import {
	BOOKING_PAGES,
	COUPONS,
	DAY,
	FIRST_VISIT,
	KEY,
	LATER,
	openGuestPages,
	POLICY_ID,
	RESERVATIONS,
	TOKEN,
	WAIT_TOKEN,
	WAITS,
} from "../support/guestPages";
import { expect, NETWORK_NOISE, test } from "../support/test";

/** 客がアプリなしで使う予約ページと確認ページ。状態ごとに開いて、はみ出し・押す大きさ・読み上げを見る */
const bookPath = `/r/${KEY}?date=${DAY}&party=2`;
const managePath = `/m/${TOKEN}`;
const waitPath = `/m/${WAIT_TOKEN}`;
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name }).first();
const shown = (page: Page, text: string | RegExp) =>
	expect(page.getByText(text).filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 });
async function inspect(page: Page, project: string, shot: string) {
	await page.evaluate(() => document.fonts.ready);
	if (process.env.SHOTS) {
		await page.screenshot({ path: `shots/guest-${shot}/${project}.png`, animations: "disabled", fullPage: true });
	}
	await expectTidy(page);
	await expectAccessible(page);
}

const BOOKING_SEES: Record<keyof typeof BOOKING_PAGES, string | RegExp> = {
	open: "19:00",
	full: /は満席です/,
	request: /お店の確認後に確定する予約です/,
	paused: /現在、ネット予約を停止しています/,
	off: "ネット予約は受け付けていません",
	practice: /練習用/,
	missing: /リンクが正しくない可能性があります/,
	error: /システムに問題が発生しています/,
	offline: /インターネットに接続されていません/,
};
for (const [key, text] of Object.entries(BOOKING_SEES)) {
	const booking = key as keyof typeof BOOKING_PAGES;
	test(`予約ページ / ${booking}`, async ({ page, guard }, info) => {
		if (["missing", "error", "offline"].includes(booking)) guard.allow(NETWORK_NOISE);
		await openGuestPages(page, { booking });
		await page.goto(bookPath);
		await shown(page, text);
		await inspect(page, info.project.name, `book-${booking}`);
	});
}

const RESERVATION_SEES: Record<keyof typeof RESERVATIONS, string | RegExp> = {
	confirmed: "ご予約内容",
	requested: "お店の確認を待っています",
	unpaid: "お手続きが完了していません",
	soon: "ご来店の予定",
	late: /受付期限を過ぎました/,
	refused: /お受けできませんでした/,
	refunded: /7,000円 を返金します/,
};
for (const [key, text] of Object.entries(RESERVATION_SEES)) {
	const reservation = key as keyof typeof RESERVATIONS;
	test(`確認ページ / ${reservation}`, async ({ page }, info) => {
		await openGuestPages(page, { reservation });
		await page.goto(managePath);
		await shown(page, text);
		await inspect(page, info.project.name, `manage-${reservation}`);
	});
}

const WAIT_SEES: Record<keyof typeof WAITS, string | RegExp> = {
	waiting: "キャンセル待ちに登録しました",
	notified: "お席が空きました",
	closed: "キャンセル待ちは終了しました",
};
for (const [key, text] of Object.entries(WAIT_SEES)) {
	const wait = key as keyof typeof WAITS;
	test(`キャンセル待ちの確認 / ${wait}`, async ({ page }, info) => {
		await openGuestPages(page, { wait });
		await page.goto(waitPath);
		await shown(page, text);
		await inspect(page, info.project.name, `wait-${wait}`);
	});
}

test("予約する: 時刻を選ぶと席を確保し、同意と質問の抜けを知らせてから確定する", async ({ page }, info) => {
	const { sent } = await openGuestPages(page, { hasPolicy: true });
	await page.goto(bookPath);
	await button(page, /^19:00/).click();
	await shown(page, /お席を確保しています/);
	expect(sent[0]).toMatchObject({
		method: "POST",
		body: { partySize: 2, startMs: Date.parse(`${DAY}T19:00:00+09:00`) },
	});
	await inspect(page, info.project.name, "flow-course");
	await button(page, "次へ").click();
	await button(page, "カードの登録へ進む").click();
	for (const problem of [
		"お名前を入力してください",
		"メールアドレスを入力してください",
		"回答を入力してください",
		/同意にチェック/,
	]) {
		await shown(page, problem);
	}
	expect(
		sent.some(({ path }) => path.endsWith("/confirm")),
		"抜けがある間は送らない",
	).toBe(false);
	await inspect(page, info.project.name, "flow-contact-problem");
	await page.getByLabel(/^お名前/).fill("見本 花子");
	// #2267 電話番号だけでは、予約の確定も変更もお知らせできない
	await page.getByLabel(/^電話番号/).fill("090-1234-5678");
	await shown(page, "メールアドレスを入力してください");
	await page.getByLabel(/^メールアドレス/).fill("hanako@example.com");
	await page.getByText("いいえ", { exact: true }).click();
	await page.getByText("キャンセルポリシーに同意します").click();
	// お知らせの受信は任意で、はじめは選択していない。選択しなくても予約できる
	await expect(page.getByRole("checkbox", { name: /お知らせをメールで受け取る（任意）/ })).not.toBeChecked();
	await button(page, "カードの登録へ進む").click();
	await expect(page).toHaveURL(new RegExp(`/m/${TOKEN}`));
	await shown(page, "予約が確定しました");
	// 通知を受信できない場合も、この URL から予約を確認できる
	await expect(page.getByLabel("予約の確認ページ")).toHaveValue(new RegExp(`/m/${TOKEN}$`));
	expect(sent.at(-1)).toMatchObject({
		body: {
			name: "見本 花子",
			phoneE164: "+819012345678",
			email: "hanako@example.com",
			agreedPolicyId: POLICY_ID,
			language: "ja",
			marketingOptIn: false,
		},
	});
	await inspect(page, info.project.name, "flow-done");
});

test("お知らせの受信: 選択したときだけ、同意を予約と一緒に送信する", async ({ page }) => {
	const { sent } = await openGuestPages(page, {});
	await page.goto(bookPath);
	await button(page, /^19:00/).click();
	await button(page, "次へ").click();
	await page.getByLabel(/^お名前/).fill("見本 花子");
	await page.getByLabel(/^メールアドレス/).fill("hanako@example.com");
	await page.getByText("いいえ", { exact: true }).click();
	await page.getByText(/お知らせをメールで受け取る（任意）/).click();
	await page.locator("main button").last().click();
	await expect(page).toHaveURL(new RegExp(`/m/${TOKEN}`));
	expect(sent.at(-1)).toMatchObject({ body: { email: "hanako@example.com", marketingOptIn: true } });
});

test("予約の完了: 確認ページの URL をコピーし、カレンダーに追加できる", async ({ page, context }, info) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await openGuestPages(page, {});
	await page.goto(managePath);
	await shown(page, /通知を受信できない場合も、この URL から/);
	const url = new URL(managePath, page.url()).href;
	await expect(page.getByLabel("予約の確認ページ")).toHaveValue(url);
	await button(page, "コピーする").click();
	await shown(page, "コピーしました");
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);

	const openMenu = () => button(page, "カレンダーに追加").click();
	await openMenu();
	await inspect(page, info.project.name, "calendar");
	const download = page.waitForEvent("download");
	await page.getByRole("menuitem").first().click();
	expect((await download).suggestedFilename()).toMatch(/\.ics$/);
	// 外部のサイトは開かず、開こうとした URL だけを確かめる
	await page.evaluate(() => {
		window.open = (target) => {
			document.documentElement.dataset.opened = String(target);
			return null;
		};
	});
	for (const [name, host] of [
		["Google カレンダー", "calendar.google.com"],
		["Outlook カレンダー", "outlook.live.com"],
	] as const) {
		await openMenu();
		await page.getByRole("menuitem", { name }).click();
		const opened = new URL((await page.locator("html").getAttribute("data-opened"))!);
		expect(opened.host).toBe(host);
		expect(opened.href, "カレンダーから確認ページを開ける").toContain(encodeURIComponent(url));
	}
});

test("確認ページの URL: コピーが許可されない環境では、選択した状態にして知らせる", async ({ page }) => {
	await openGuestPages(page, {});
	await page.addInitScript(() => {
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText: () => Promise.reject(new Error("NotAllowed")) },
		});
	});
	await page.goto(managePath);
	await button(page, "コピーする").click();
	await shown(page, /コピーできませんでした/);
	const field = page.getByLabel("予約の確認ページ");
	await expect(field).toBeFocused();
	expect(
		await field.evaluate((input: HTMLInputElement) => input.selectionEnd! - input.selectionStart!),
		"全体を選択している",
	).toBe((await field.inputValue()).length);
});

test("クーポン: 来店日に使えるものだけを選べる。断られても席は確保したまま、選び直して確定できる", async ({
	page,
	guard,
}, info) => {
	guard.allow(NETWORK_NOISE);
	const { sent } = await openGuestPages(page, { hasCoupons: true });
	await page.goto(bookPath);
	await button(page, /^19:00/).click();
	await button(page, "次へ").click();
	await page.getByLabel(/^お名前/).fill("見本 花子");
	await page.getByLabel(/^電話番号/).fill("090-1234-5678");
	await page.getByLabel(/^メールアドレス/).fill("hanako@example.com");
	await page.getByText("いいえ", { exact: true }).click();
	await expect(page.getByText(LATER)).toHaveCount(0);
	await page.getByText(FIRST_VISIT).click();
	await inspect(page, info.project.name, "coupon-pick");
	await button(page, "この内容で予約する").click();
	await expect(page.getByRole("alert").getByText(/クーポンは.*利用できません/)).toBeInViewport({ ratio: 1 });
	await shown(page, /お席を確保しています/);
	await expect(page.getByRole("radio", { name: "クーポンを利用しない" })).toBeChecked();
	await inspect(page, info.project.name, "coupon-refused");
	await page.getByText(COUPONS[0]!.title).click();
	await button(page, "この内容で予約する").click();
	await shown(page, "予約が確定しました");
	expect(sent.at(-1)).toMatchObject({ body: { couponId: COUPONS[0]!.id } });
	await shown(page, COUPONS[0]!.title);
	await inspect(page, info.project.name, "coupon-attached");
});

test("来店の前日: 予定に変更がないことを、1 回の操作でお店に連絡する", async ({ page }) => {
	const { sent } = await openGuestPages(page, { reservation: "soon" });
	await page.goto(managePath);
	await button(page, "来店する").click();
	await shown(page, "来店の予定をお店に連絡しました");
	expect(sent).toEqual([expect.objectContaining({ method: "POST", path: expect.stringMatching(/\/reconfirm$/) })]);
	await expect(page.getByRole("button", { name: "来店する" })).toHaveCount(0);
});

test("キャンセルする: 請求する額を見せてから、その額で送る", async ({ page }, info) => {
	const { sent } = await openGuestPages(page, { feeMinor: 6000 });
	await page.goto(managePath);
	await button(page, "予約をキャンセルする").click();
	await shown(page, /6,000/);
	await inspect(page, info.project.name, "cancel-fee");
	await page.getByRole("button", { name: "キャンセルする", exact: true }).click();
	await shown(page, "予約をキャンセルしました");
	expect(sent.at(-1)).toMatchObject({ body: { shownFeeMinor: 6000 } });
	// 確認の画面を閉じたあとも、請求される額が残る
	await shown(page, /キャンセル料は 6,000円 です/);
	await inspect(page, info.project.name, "cancelled-fee");
});

for (const [lang, htmlLang] of [
	["en", "en"],
	["zh-Hant", "zh-Hant"],
	["zh-Hans", "zh-Hans"],
	["ko", "ko"],
] as const) {
	test(`${lang} で予約の入力まで進む`, async ({ page }, info) => {
		await openGuestPages(page, { hasPolicy: true });
		await page.goto(`${bookPath}&lang=${lang}`);
		await button(page, /^19:00/).click();
		await expect(page.locator("html")).toHaveAttribute("lang", htmlLang);
		await expect(page.getByRole("radio").first()).toBeAttached();
		await page.locator("main button").last().click();
		await expect(page.locator("input[autocomplete=name]")).toBeVisible();
		await inspect(page, info.project.name, `contact-${lang}`);
	});
}
