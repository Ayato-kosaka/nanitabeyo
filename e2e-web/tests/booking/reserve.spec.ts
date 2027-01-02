import type { Page } from "@playwright/test";
import { expect, test } from "../../fixtures/test";
import { PRERENDER_MISS_HYDRATION_NOISE } from "../../utils/consoleNoise";
import {
	BOOKING_RESTAURANT_ID,
	BOOKING_START,
	LONG_COURSE_NAME,
	LONG_STORE_NAME,
	mockBooking,
	mockNotices,
	STORE_NAME,
	type BookingScene,
} from "../../utils/guestBooking";

/**
 * #2194 店のページ → 予約 → 変更 → キャンセル の通しと、画面の撮影。
 *
 * API は `utils/guestBooking.ts` が差し替える（dev の DB にも、店にも、何も送らない）。
 * 撮った画面は HTML レポートに付く。`BOOKING_SHOTS=<フォルダ>` を付けると、そのフォルダにも書き出す。
 */
const storePath = (locale = "ja-JP") => `/${locale}/restaurant/${BOOKING_RESTAURANT_ID}`;
const last = (page: Page, id: string | RegExp) => page.getByTestId(id).last();

test.use({
	viewport: { width: 390, height: 844 },
	// 店のページと予約の画面は prerender されない動的ルートで、ここではどのテストも URL で直接開く
	allowedConsoleErrors: PRERENDER_MISS_HYDRATION_NOISE,
});

/** 縦に長い画面も、下まで 1 枚に収める */
async function shoot(page: Page, name: string): Promise<void> {
	const size = page.viewportSize()!;
	await page.waitForTimeout(600);
	const hidden = await page.evaluate(() =>
		Math.max(
			0,
			...[...document.querySelectorAll("div")]
				.filter(
					(node) => node.clientWidth > innerWidth / 2 && ["auto", "scroll"].includes(getComputedStyle(node).overflowY),
				)
				.map((node) => node.scrollHeight - node.clientHeight),
		),
	);
	await page.setViewportSize({ width: size.width, height: Math.min(6000, size.height + hidden) });
	await page.waitForTimeout(300);
	const folder = process.env.BOOKING_SHOTS;
	const body = await page.screenshot(folder ? { path: `${folder}/${name}.png` } : {});
	await test.info().attach(name, { body, contentType: "image/png" });
	await page.setViewportSize(size);
}
/** どの幅・言語でも、横にはみ出さない */
const expectNoOverflow = async (page: Page) =>
	expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
async function fillContact(page: Page): Promise<void> {
	await last(page, "booking-name").fill("見本 花子");
	// 予約の通知はメールで送るため、ログインしていないお客様には必須（#2267）
	await last(page, "booking-email").fill("hanako@example.com");
	await last(page, "booking-phone").fill("09012345678");
}

test("店のページ → 予約 → 変更 → キャンセル", async ({ page }) => {
	const { calls } = await mockBooking(page, { hasPhotos: true });
	await page.goto(storePath());
	await expect(last(page, "restaurant-detail-reserve-button")).toBeVisible({ timeout: 30_000 });
	await shoot(page, "1-store");
	await last(page, "restaurant-detail-reserve-button").click();

	await expect(last(page, "booking-days")).toBeVisible();
	await page
		.getByRole("button", { name: /^19:00/ })
		.last()
		.click();
	// 店のページから、最初に空いている日で始まる
	expect(calls.find(({ path }) => path.endsWith("/holds"))?.body).toMatchObject({ startMs: BOOKING_START });
	await last(page, "booking-next").click();
	await expect(last(page, "booking-submit")).toBeVisible();
	await shoot(page, "2-contact");
	// 連絡先が無いままでは送らない
	await last(page, "booking-submit").click();
	expect(calls.some(({ path }) => path.endsWith("/confirm"))).toBe(false);
	await fillContact(page);
	await last(page, "booking-submit").click();

	await expect(last(page, "booking-status")).toHaveText("予約が確定しました");
	expect(calls.find(({ path }) => path.endsWith("/confirm"))?.body).toMatchObject({
		name: "見本 花子",
		email: "hanako@example.com",
		phoneE164: "+819012345678",
	});
	// 予約を開く鍵は、URL に出さない（行動ログに残るため）
	expect(page.url()).not.toContain("nbm_");
	await expect(page.getByText(/ 19:00$/).last()).toBeVisible();
	await shoot(page, "3-booked");

	await last(page, "booking-change").click();
	await page
		.getByRole("button", { name: /^20:00/ })
		.last()
		.click();
	await last(page, "booking-change-submit").click();
	await expect(last(page, "booking-change")).toBeVisible();
	await expect(page.getByText(/ 20:00$/).last()).toBeVisible();

	await last(page, "booking-cancel").click();
	await expect(last(page, "booking-cancel-fee")).toBeVisible();
	await shoot(page, "4-cancel");
	await last(page, "booking-cancel-confirm").click();
	await expect(last(page, "booking-again")).toBeVisible();
	await expect(last(page, "booking-cancel")).toHaveCount(0);
	await shoot(page, "5-cancelled");
});

test("予約を受けていない店では、予約の案内も問い合わせも出さない", async ({ page }) => {
	const asked: string[] = [];
	page.on("request", (request) => asked.push(new URL(request.url()).pathname));
	await mockBooking(page, { isPlain: true });
	await page.goto(storePath());
	await expect(page.getByTestId("restaurant-detail-footer")).toBeVisible({ timeout: 30_000 });
	await shoot(page, "6-plain");
	await expect(page.getByTestId("restaurant-detail-reserve-button")).toHaveCount(0);
	expect(asked.filter((path) => /\/(booking|coupons|photos|news)(\/|$)/.test(path))).toEqual([]);
});

test("来店の前日: 予定に変更がないことをお店に連絡する", async ({ page }) => {
	const startMs = Date.now() + 20 * 3_600_000;
	const { calls } = await mockBooking(page, { existing: { startMs, endMs: startMs + 7_200_000 } });
	await page.goto("/ja-JP/bookings");
	await page
		.getByTestId(/^booking-row-/)
		.first()
		.click();
	await expect(last(page, "booking-visit")).toBeVisible();
	await shoot(page, "7-visit");
	await last(page, "booking-visit-submit").click();
	await expect(last(page, "booking-visit")).toHaveCount(0);
	expect(calls.filter(({ path }) => path.endsWith("/reconfirm"))).toHaveLength(1);
});

test("来店の後: 写真や感想を投稿する画面を開く", async ({ page }) => {
	const startMs = Date.now() - 26 * 3_600_000;
	await mockBooking(page, {
		existing: { status: "left", startMs, endMs: startMs + 7_200_000, canChange: false, canCancel: false },
	});
	await page.goto("/ja-JP/bookings");
	await page
		.getByTestId(/^booking-row-/)
		.first()
		.click();
	await expect(last(page, "booking-review")).toBeVisible();
	await shoot(page, "8-visited");
	await last(page, "booking-review").click();
	await expect(page).toHaveURL(new RegExp(`/restaurant/${BOOKING_RESTAURANT_ID}/review`));
});

test("カードの登録が要る予約: 規則への同意と、手続きの続き", async ({ page }) => {
	const { calls } = await mockBooking(page, { needsCard: true });
	await page.goto(`${storePath()}/reserve`);
	await page
		.getByRole("button", { name: /^19:00/ })
		.last()
		.click();
	await last(page, "booking-next").click();
	await fillContact(page);
	await last(page, "booking-submit").click();
	expect(calls.some(({ path }) => path.endsWith("/confirm"))).toBe(false);
	await shoot(page, "9-terms");
	await last(page, "booking-agree").click();
	await last(page, "booking-submit").click();
	await expect(last(page, "booking-pay")).toBeVisible();
	await shoot(page, "10-pay");
});

test("お知らせ: 予約の通知を選ぶと、その予約を開く。通知の設定に予約の項目がある", async ({ page }) => {
	await mockBooking(page, { existing: {} });
	await mockNotices(page);
	await page.goto("/ja-JP/notifications");
	await expect(last(page, "notification-item-reminder")).toBeVisible({ timeout: 30_000 });
	await expect(last(page, "notification-item-visit_followup")).toBeVisible();
	await expectNoOverflow(page);
	await shoot(page, "11-notices");
	await last(page, "notification-item-changed").click();
	await expect(page).toHaveURL(/\/ja-JP\/bookings\//);
	await expect(page.getByText(STORE_NAME).last()).toBeVisible();

	await page.goto("/ja-JP/profile/notifications");
	await expect(last(page, "settings-notifications-bookings")).toBeVisible({ timeout: 30_000 });
	await expect(last(page, "settings-notifications-visit_followups")).toBeVisible();
	await shoot(page, "12-notice-settings");
});

const LOOKS: readonly { name: string; scene: BookingScene; locale?: string; isDark?: boolean; width?: number }[] = [
	{ name: "photo", scene: { hasPhotos: true } },
	{ name: "no-photo", scene: {} },
	{ name: "full", scene: { isFull: true } },
	{ name: "long", scene: { hasPhotos: true, storeName: LONG_STORE_NAME, hasLongCourse: true } },
	{ name: "arabic", scene: { hasPhotos: true }, locale: "ar-SA" },
	{ name: "dark", scene: { hasPhotos: true }, isDark: true },
	{ name: "ipad", scene: { hasPhotos: true }, width: 1180 },
	{ name: "pc", scene: { hasPhotos: true }, width: 1440 },
];
for (const { name, scene, locale, isDark, width } of LOOKS) {
	test(`見た目: ${name}`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: isDark ? "dark" : "light" });
		if (width) await page.setViewportSize({ width, height: 860 });
		await mockBooking(page, scene);
		await page.goto(storePath(locale));
		await expect(last(page, "restaurant-detail-reserve-button")).toBeVisible({ timeout: 30_000 });
		// 長い店名は文節で改行する。読み上げの名前は 1 つのまま
		await expect(last(page, "restaurant-detail-name")).toHaveAccessibleName(scene.storeName ?? STORE_NAME);
		await expectNoOverflow(page);
		await shoot(page, `look-${name}-store`);
		await page.goto(`${storePath(locale)}/reserve`);
		await expect(last(page, "booking-days")).toBeVisible({ timeout: 30_000 });
		if (scene.isFull) await expect(last(page, "booking-wait-open")).toBeVisible();
		else {
			await page
				.getByRole("button", { name: /^19:00/ })
				.last()
				.click();
			if (scene.hasLongCourse) await expect(page.getByText(LONG_COURSE_NAME).last()).toBeVisible();
		}
		await expectNoOverflow(page);
		await shoot(page, `look-${name}-reserve`);
	});
}
