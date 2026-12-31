import { test, expect } from "../../fixtures/test";
import { DishCategoriesPage } from "../../pages/DishCategoriesPage";
import { RestaurantDetailPage } from "../../pages/RestaurantDetailPage";
import { ResultPage } from "../../pages/ResultPage";
import { SearchPage } from "../../pages/SearchPage";
import { PRERENDER_MISS_HYDRATION_NOISE } from "../../utils/consoleNoise";
import { stubDishCategoryAndResults } from "../../utils/network";
import {
	MOCK_RESTAURANT_ID,
	MOCK_RESTAURANT_NAME,
	buildMockDishMediaEntry,
	mockRestaurantDetail,
	mockRestaurantReport,
} from "../../utils/restaurantDetail";

/**
 * 🏪 店舗詳細を «使う» 通しのテスト（#2194）
 *
 * `restaurant-routes.spec.ts` は URL を直接開いて «ルートとして成り立つか» を見る。
 * ここでは人が実際に通る順（探した結果 → 店 → 投稿 → 戻る、間違いを見つけて報告する）を見る。
 *
 * API はすべて固定する。提案は AI、検索は Google Places の日次枠を使うため、
 * 店舗詳細より手前の都合で落ちるテストにしない。
 */
test.describe("店舗詳細までの通し（#2194）", () => {
	// 起動 → 検索 → 提案 → 結果 → 店 と画面をまたぐので、既定の 30 秒では余裕が無い
	test.setTimeout(90_000);
	test.use({ mockLocationSearch: true });

	// ─ 手順 ─
	//   1. 場所を選んで探し、提案された料理を選んで結果を開く
	//   2. 結果の店のボタンから店舗詳細を開く（店名・写真・投稿が出る）
	//   3. 投稿を開いて閉じると店舗詳細へ戻る
	//   4. さらに戻ると、探した結果へ戻る（検索のやり直しにならない）
	test("結果 → 店舗詳細 → 投稿 → 戻る", async ({ appPage }) => {
		const searchPage = new SearchPage(appPage);
		const dishCategoriesPage = new DishCategoriesPage(appPage);
		const resultPage = new ResultPage(appPage);
		const detailPage = new RestaurantDetailPage(appPage);
		await stubDishCategoryAndResults(appPage.context(), [buildMockDishMediaEntry()]);
		await mockRestaurantDetail(appPage, { withDishMedia: true });

		await searchPage.typeLocation("渋谷");
		await searchPage.selectLocationSuggestion(0);
		await searchPage.submitButton.click();
		await dishCategoriesPage.expectLoaded();
		await dishCategoriesPage.chooseFirstDishCategory();
		await resultPage.expectLoaded();

		await resultPage.restaurantButton.click();
		await detailPage.expectOpened();
		await expect(detailPage.name).toHaveText(MOCK_RESTAURANT_NAME);
		await expect(detailPage.heroItems).toHaveCount(1);

		await detailPage.firstReviewTile.click();
		await detailPage.expectFeedOpened();
		await expect(detailPage.feedEmpty).toHaveCount(0);

		await detailPage.feedCloseButton.click();
		await detailPage.expectOpened();
		await expect(detailPage.name).toBeVisible();

		await detailPage.goBack();
		await expect(appPage).not.toHaveURL(/\/restaurant\//);
		await expect(resultPage.restaurantButton).toBeVisible();
	});
});

test.describe("店舗詳細を URL で直接開いて使う（#2194）", () => {
	// 店舗詳細は prerender されない動的ルートなので、URL で直接開くと React の #418 が必ず 1 回出る
	// （同じ URL を開く restaurant-routes.spec.ts と同じ。理由は utils/consoleNoise.ts）。
	// 画面の遷移だけで店舗詳細へ進む上の通しの試験には適用しない
	test.use({ allowedConsoleErrors: PRERENDER_MISS_HYDRATION_NOISE });

	// ─ 主ボタンは 1 つ。電話が分かる店は電話、分からない店は経路 ─
	test("電話の有無で下のボタンが決まる", async ({ appPage }) => {
		const detailPage = new RestaurantDetailPage(appPage);

		await mockRestaurantDetail(appPage, { withPhone: true });
		await detailPage.goto();
		await expect(detailPage.callButton).toBeVisible();
		await expect(detailPage.directionsPrimaryButton).toHaveCount(0);

		// 後から登録した方が先に当たるので、同じページでもう一度呼べば差し替わる
		await mockRestaurantDetail(appPage, { withPhone: false });
		await detailPage.goto();
		await expect(detailPage.directionsPrimaryButton).toBeVisible();
		await expect(detailPage.callButton).toHaveCount(0);
	});

	// ─ 手順 ─
	//   1. «この情報が違う» を開く。項目を選ぶまで送れない
	//   2. 営業時間を選ぶ。正しい値を書くまで送れない
	//   3. 送ると、選んだ項目と書いた値がこの店の報告として届き、受付の表示が出る
	//   4. 閉じて開き直すと、前の入力は残っていない（別の報告に混ざらない）
	test("間違いを報告できる", async ({ appPage }) => {
		const detailPage = new RestaurantDetailPage(appPage);
		await mockRestaurantDetail(appPage);
		const reports = await mockRestaurantReport(appPage);

		await detailPage.goto();
		await detailPage.expectOpened();
		await detailPage.reportButton.click();
		await expect(detailPage.reportSubmitButton).toBeDisabled();

		await detailPage.reportField("opening_hours").click();
		await expect(detailPage.reportSubmitButton).toBeDisabled();
		await detailPage.reportValueInput.fill("11:00〜14:00、月曜定休");
		await detailPage.reportSubmitButton.click();

		await expect(detailPage.reportAccepted).toBeVisible();
		expect(reports.received()).toEqual([
			{ restaurantId: MOCK_RESTAURANT_ID, field: "opening_hours", proposedValue: "11:00〜14:00、月曜定休" },
		]);

		await detailPage.reportAcceptedCloseButton.click();
		await expect(detailPage.reportAccepted).toHaveCount(0);
		await detailPage.reportButton.click();
		await expect(detailPage.reportSubmitButton).toBeDisabled();
		await expect(detailPage.reportValueInput).toHaveCount(0);
	});

	// ─ 値の要らない項目（閉店）は、選んだだけで送れる ─
	test("閉店の報告は値を求めない", async ({ appPage }) => {
		const detailPage = new RestaurantDetailPage(appPage);
		await mockRestaurantDetail(appPage);
		const reports = await mockRestaurantReport(appPage);

		await detailPage.goto();
		await detailPage.reportButton.click();
		await detailPage.reportField("closed").click();
		await expect(detailPage.reportValueInput).toHaveCount(0);
		await detailPage.reportSubmitButton.click();

		await expect(detailPage.reportAccepted).toBeVisible();
		expect(reports.received()).toEqual([{ restaurantId: MOCK_RESTAURANT_ID, field: "closed" }]);
	});
});
