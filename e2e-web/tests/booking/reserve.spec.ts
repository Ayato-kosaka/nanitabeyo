import type { Page } from "@playwright/test";
import { expect, test } from "../../fixtures/test";
import { PRERENDER_MISS_HYDRATION_NOISE } from "../../utils/consoleNoise";
import {
	BOOKING_RESTAURANT_ID,
	BOOKING_START,
	COUPON,
	LONG_COURSE_NAME,
	LONG_STORE_NAME,
	mockBooking,
	mockNotices,
	STORE_NAME,
	type BookingScene,
} from "../../utils/guestBooking";
import { stubDishCategoryAndResults } from "../../utils/network";
import { buildMockDishMediaEntry } from "../../utils/restaurantDetail";

/**
 * #2194 店のページ → 予約 → 変更 → キャンセル の通しと、画面の撮影。
 *
 * API は `utils/guestBooking.ts` が差し替える（dev の DB にも、店にも、何も送らない）。
 * 撮った画面は HTML レポートに付く。`BOOKING_SHOTS=<フォルダ>` を付けると、そのフォルダにも書き出す。
 */
const storePath = (locale = "ja-JP") => `/${locale}/restaurant/${BOOKING_RESTAURANT_ID}`;
const SEARCH = {
	locationQuery: "渋谷駅",
	address: "country:JP, administrative_area_level_1:Tokyo, locality:Shibuya",
	location: { latitude: 35.6585, longitude: 139.703 },
	distance: 800,
	priceLevels: [],
	localLanguageCode: "ja",
};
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
/** 1 行に収まらない名称には、文節の位置で改行が入り、空白は改行に置き換わる。改行の位置によらず一致させる */
const nameOf = (name: string) =>
	new RegExp([...name.replace(/\s/g, "")].map((char) => char.replace(/[.*+?^${}()|[\]\\]/, "\\$&")).join("\\s*"));
/** どの幅・言語でも、横にはみ出さない */
const expectNoOverflow = async (page: Page) =>
	expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
/** 店舗詳細の「予約する」から、日時の画面を開く */
async function openReserve(page: Page, shot?: string): Promise<void> {
	await expect(last(page, "restaurant-detail-reserve-button")).toBeVisible({ timeout: 30_000 });
	if (shot) await shoot(page, shot);
	await last(page, "restaurant-detail-reserve-button").click();
	await expect(last(page, "booking-days")).toBeVisible();
}
/** 19:00（1 日の始まりから 1140 分）を選ぶ */
const pickTime = (page: Page) => last(page, "booking-slot-1140").click();
async function fillContact(page: Page): Promise<void> {
	await last(page, "booking-name").fill("見本 花子");
	await last(page, "booking-phone").fill("09012345678");
}

test("店のページ → 予約 → 変更 → キャンセル", async ({ page }) => {
	const { calls } = await mockBooking(page, { hasPhotos: true });
	await page.goto(storePath());
	await openReserve(page, "1-store");

	await expect(last(page, "booking-days")).toBeVisible();
	await pickTime(page);
	// 日付を選んでいないときは、最初に空いている日で進む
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
		phoneE164: "+819012345678",
	});
	// 予約を開く鍵は、URL に出さない（行動ログに残るため）
	expect(page.url()).not.toContain("nbm_");
	await expect(page.getByText(/ 19:00$/).last()).toBeVisible();
	await shoot(page, "3-booked");

	await last(page, "booking-change").click();
	await last(page, "booking-slot-1200").click();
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

test("予約の途中で戻ると 1 段階ずつ戻り、入力を保持する。最初の段階から離れると席を解放する", async ({ page }) => {
	const { calls } = await mockBooking(page, { hasPhotos: true });
	const releases = () => calls.filter(({ method, path }) => method === "DELETE" && path.endsWith("/hold"));
	await page.goto(storePath());
	await openReserve(page);
	await last(page, "booking-party-4").click();
	await pickTime(page);
	await last(page, "booking-next").click();
	await fillContact(page);

	// ブラウザーの戻る（iOS のスワイプも同じ履歴を使う）
	await page.goBack();
	await expect(last(page, "booking-next")).toBeVisible();
	await page.goBack();
	await expect(last(page, "booking-days")).toBeVisible();
	await expect(last(page, "booking-party-4")).toHaveAttribute("aria-checked", "true");
	expect(releases()).toHaveLength(0);

	await pickTime(page);
	await last(page, "booking-next").click();
	await expect(last(page, "booking-name")).toHaveValue("見本 花子");
	await expect(last(page, "booking-phone")).toHaveValue("09012345678");

	// 画面の左上の戻る
	await last(page, "reserve-screen-back").click();
	await expect(last(page, "booking-next")).toBeVisible();
	await last(page, "reserve-screen-back").click();
	await expect(last(page, "booking-days")).toBeVisible();
	expect(releases()).toHaveLength(0);
	await page.goBack();
	await expect(page).toHaveURL(new RegExp(`/restaurant/${BOOKING_RESTAURANT_ID}$`));
	await expect.poll(() => releases().length).toBe(1);
});

test("連絡先の画面で再読み込みした後も、戻る操作は 1 回で効く", async ({ page }) => {
	await mockBooking(page, { hasPhotos: true });
	await page.goto(storePath());
	await openReserve(page);
	await pickTime(page);
	await last(page, "booking-next").click();
	await expect(last(page, "booking-submit")).toBeVisible();

	// 確保した席は引き継がないため、日時の選択からやり直す
	await page.reload();
	await expect(last(page, "booking-days")).toBeVisible({ timeout: 30_000 });
	await page.waitForTimeout(1_000);
	await page.goBack();
	await expect(page).toHaveURL(new RegExp(`/restaurant/${BOOKING_RESTAURANT_ID}$`));
});

test("ネット予約の停止中は、理由と「電話で予約する」を表示する", async ({ page }) => {
	await mockBooking(page, { hasPhotos: true, isPaused: true });
	await page.goto(storePath());
	await expect(last(page, "restaurant-detail-call")).toBeVisible({ timeout: 30_000 });
	await expect(last(page, "restaurant-detail-booking-closed")).toHaveText("ネット予約は停止中です");
	await expect(page.getByTestId("restaurant-detail-reserve-button")).toHaveCount(0);
	await shoot(page, "13-paused");
});

test("店舗提案の特典の行は条件の中身を書き、押すとクーポンの内容を開いた店舗詳細へ進む", async ({ page }) => {
	await mockBooking(page, { hasPhotos: true, hasCoupon: true });
	const entry = buildMockDishMediaEntry();
	await stubDishCategoryAndResults(page.context(), [
		{ ...entry, restaurant: { ...entry.restaurant, id: BOOKING_RESTAURANT_ID, name: STORE_NAME } },
	]);
	await page.goto(`/ja-JP/search/dish-categories?searchParams=${encodeURIComponent(JSON.stringify(SEARCH))}`);
	await page.getByTestId("dish-categories-choose-button").first().click({ timeout: 30_000 });
	const benefit = page.getByTestId("dish-media-benefit-active");
	await expect(benefit).toHaveText("クーポンビール1杯無料会計￥3,000以上（税込）", { timeout: 30_000 });
	expect((await benefit.boundingBox())?.height).toBeGreaterThanOrEqual(43.5);

	await benefit.click();
	await expect(page).toHaveURL(new RegExp(`/restaurant/${BOOKING_RESTAURANT_ID}\\?.*coupon=${COUPON.id}`));
	await expect(last(page, "restaurant-detail-coupons-sheet")).toBeVisible();
	await shoot(page, "14-benefit");
	await last(page, "coupon-book").click();
	await expect(page).toHaveURL(new RegExp(`/reserve\\?.*coupon=${COUPON.id}`));
	await expect(last(page, "booking-coupon-usable")).toBeVisible();
});

test("予約を受けていない店では、予約の案内も問い合わせも出さない", async ({ page }) => {
	const asked: string[] = [];
	page.on("request", (request) => asked.push(new URL(request.url()).pathname));
	await mockBooking(page, { isPlain: true });
	await page.goto(storePath());
	await expect(page.getByTestId("restaurant-detail-google-maps-button")).toBeVisible({ timeout: 30_000 });
	await expect(page.getByTestId("restaurant-opening-hours")).toBeVisible();
	await shoot(page, "6-plain");
	await expect(page.getByTestId("restaurant-detail-footer")).toHaveCount(0);
	await expect(page.getByTestId("restaurant-detail-call")).toHaveCount(0);
	expect(asked.filter((path) => /\/(booking|menus|coupons)(\/|$)/.test(path))).toEqual([]);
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
	await pickTime(page);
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
		await expect(page.getByText(nameOf(scene.storeName ?? STORE_NAME)).first()).toBeVisible();
		await expectNoOverflow(page);
		await shoot(page, `look-${name}-store`);
		await page.goto(`${storePath(locale)}/reserve`);
		await expect(last(page, "booking-days")).toBeVisible({ timeout: 30_000 });
		if (scene.isFull) await expect(last(page, "booking-wait-open")).toBeVisible();
		else {
			await pickTime(page);
			if (scene.hasLongCourse) await expect(page.getByText(LONG_COURSE_NAME).last()).toBeVisible();
		}
		await expectNoOverflow(page);
		await shoot(page, `look-${name}-reserve`);
	});
}
