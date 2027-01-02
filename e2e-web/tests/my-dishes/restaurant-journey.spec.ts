import type { RestaurantDishes } from "@shared/contracts/dishes";
import { test, expect } from "../../fixtures/test";
import { DishCategoriesPage } from "../../pages/DishCategoriesPage";
import { RestaurantDetailPage } from "../../pages/RestaurantDetailPage";
import { ResultPage } from "../../pages/ResultPage";
import { SearchPage } from "../../pages/SearchPage";
import { PRERENDER_MISS_HYDRATION_NOISE } from "../../utils/consoleNoise";
import { stubDishCategoryAndResults } from "../../utils/network";
import {
	MOCK_IMAGE,
	MOCK_PHONE,
	MOCK_RESTAURANT_ID,
	MOCK_RESTAURANT_NAME,
	buildMockDishMediaEntry,
	mockRestaurantDetail,
	mockRestaurantReport,
	restaurantDetailPath,
} from "../../utils/restaurantDetail";

/** 店舗が登録した料理。写真のある 2 品と、写真の無い 2 品 */
const registered = (
	id: string,
	name: string,
	amount: number,
	isDrink: boolean,
): { card: RestaurantDishes["cards"][number]; row: RestaurantDishes["priceList"][number]["dishes"][number] } => {
	const price = { amount, lunch: null, currency: "JPY", isFrom: false, note: null };
	const shared = { name, price, servingSlots: [], isDrink, isSoldOut: false, soldOutSlots: [], dishCategoryId: "Q1" };
	return {
		card: {
			...shared,
			id: `card-${id}`,
			type: "registered",
			menuItemId: id,
			dishId: `dish-${id}`,
			rating: null,
			cover: {
				dishMediaId: `media-${id}`,
				thumbnailUrl: MOCK_IMAGE,
				isVideo: false,
				origin: "store",
				isSponsored: false,
			},
			mediaCount: 1,
		},
		row: {
			...shared,
			id,
			description: null,
			takeoutPrice: null,
			deliveryPrice: null,
			serveFromMinute: null,
			serveUntilMinute: null,
			listedUntil: null,
			labels: [],
			isSignature: false,
			allergens: { status: "unchecked", contains: [], mayContain: [], checkedMs: null },
			options: [],
		},
	};
};
const MENU: RestaurantDishes = {
	cards: [registered("a", "唐揚げ", 780, false).card, registered("b", "生ビール", 550, true).card],
	priceList: [
		{ id: "s1", name: "ごはん", dishes: [registered("c", "焼きおにぎり", 300, false).row] },
		{ id: "s2", name: "ソフトドリンク", dishes: [registered("d", "烏龍茶", 350, true).row] },
	],
	filters: ["drink"],
};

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
	//   2. 結果の店のボタンから店舗詳細を開く（店名と料理が出る）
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
		await expect(detailPage.dishTiles).toHaveCount(1);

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

	// ─ 予約を受けていない店。画面の下は地図で、電話は分かる店だけ店名の横に出る ─
	test("電話の有無で、店名の横の操作が決まる", async ({ appPage }) => {
		const detailPage = new RestaurantDetailPage(appPage);

		await mockRestaurantDetail(appPage, { withPhone: true });
		await detailPage.goto();
		await expect(detailPage.callButton).toBeVisible();
		await expect(detailPage.googleMapsButton).toBeVisible();

		// 後から登録した方が先に当たるので、同じページでもう一度呼べば差し替わる
		await mockRestaurantDetail(appPage, { withPhone: false });
		await detailPage.goto();
		await expect(detailPage.googleMapsButton).toBeVisible();
		await expect(detailPage.callButton).toHaveCount(0);
	});

	// ─ 手順 ─
	//   1. «飲み物» を選ぶと、写真の一覧と価格の一覧の両方が飲み物だけになる
	//   2. «すべて» を選ぶと、元に戻る
	//   3. 店舗情報を開くと、住所と電話番号が出る
	test("店の料理を絞り込み、店舗情報を見る（#2404）", async ({ appPage }) => {
		const detailPage = new RestaurantDetailPage(appPage);
		await mockRestaurantDetail(appPage, { withPhone: true, dishes: MENU });
		await detailPage.goto();
		await expect(detailPage.dishTiles).toHaveCount(2);
		await expect(detailPage.priceRows).toHaveCount(2);

		await detailPage.dishFilter("drink").click();
		await expect(detailPage.dishTiles).toHaveText([/生ビール/]);
		await expect(detailPage.priceRows).toHaveText([/烏龍茶/]);
		await detailPage.dishFilter("all").click();
		await expect(detailPage.dishTiles).toHaveCount(2);

		await detailPage.infoButton.click();
		await expect(detailPage.infoSheet).toContainText("東京都千代田区丸の内1-1-1");
		await expect(detailPage.infoSheet).toContainText(MOCK_PHONE.display);
	});

	// ─ 手順 ─
	//   1. 店舗が登録した料理を開くと、料理名と税込の価格が出る
	//   2. «料理の詳細» で詳しい内容のシートを開き、閉じると再生画面に残る
	//   3. 店舗詳細に戻り、写真の無い料理の行を押すと、同じシートが開く
	test("店舗が登録した料理を開き、詳しい内容を見る（#2404）", async ({ appPage }) => {
		const detailPage = new RestaurantDetailPage(appPage);
		await mockRestaurantDetail(appPage, {
			dishes: MENU,
			registeredDishes: [registered("a", "唐揚げ", 780, false).row],
		});
		await detailPage.goto();
		await detailPage.firstReviewTile.click();
		await detailPage.expectFeedOpened();
		await expect(detailPage.feedDishName).toHaveText("唐揚げ");
		await expect(detailPage.feedDishPrice).toHaveText("￥780 （税込）");

		await detailPage.feedDishDetailButton.click();
		await expect(detailPage.dishDetailSheet).toContainText("アレルギーは店舗にご確認ください。");
		await detailPage.dishDetailCloseButton.click();
		await expect(detailPage.dishDetailSheet).toHaveCount(0);
		await expect(detailPage.feedDishName).toBeVisible();

		await detailPage.feedCloseButton.click();
		await detailPage.expectOpened();
		await detailPage.priceRows.first().click();
		await expect(detailPage.dishDetailSheet).toContainText("焼きおにぎり");
		await expect(detailPage.dishDetailSheet).toContainText("￥300");
	});

	// ─ 以前に公開した «メニュー» と «お店の動画» の URL は、料理の一覧がある店舗詳細へ移る ─
	for (const segment of ["menu", "videos"]) {
		test(`/${segment} の URL は店舗詳細を開く（#2404）`, async ({ appPage }) => {
			const detailPage = new RestaurantDetailPage(appPage);
			await mockRestaurantDetail(appPage, { withDishMedia: true });
			await appPage.goto(`${restaurantDetailPath()}/${segment}`);
			await detailPage.expectOpened();
			await expect(detailPage.firstReviewTile).toBeVisible();
		});
	}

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

test.describe("料理を取得できないとき（#2404）", () => {
	// 取得の失敗と、掲載が終わった料理（404）を作るので、その通信の失敗がコンソールに出る
	test.use({
		allowedConsoleErrors: [...PRERENDER_MISS_HYDRATION_NOISE, "net::ERR_INTERNET_DISCONNECTED", "status of 404"],
	});

	test("「まだありません」とは書かず、再試行で一覧が出る", async ({ appPage }) => {
		const detailPage = new RestaurantDetailPage(appPage);
		await mockRestaurantDetail(appPage, { withDishMedia: true });
		let isDown = true;
		await appPage.route(/\/v1\/restaurants\/[^/?]+\/dishes(\?.*)?$/, (route) =>
			isDown ? route.abort("internetdisconnected") : route.fallback(),
		);
		await detailPage.goto();
		await expect(detailPage.dishesRetryButton).toBeVisible();
		await expect(appPage.getByTestId("restaurant-reviews-empty")).toHaveCount(0);

		isDown = false;
		await detailPage.dishesRetryButton.click();
		await expect(detailPage.firstReviewTile).toBeVisible();
	});

	test("料理を開いた画面でも、再試行で表示する。掲載が終わった料理では、店舗の料理の一覧へ戻る", async ({
		appPage,
	}) => {
		const detailPage = new RestaurantDetailPage(appPage);
		await mockRestaurantDetail(appPage, { withDishMedia: true });
		let isDown = true;
		await appPage.route(/\/dishes\/[^/?]+\/media(\?.*)?$/, (route) =>
			isDown ? route.abort("internetdisconnected") : route.fallback(),
		);
		await detailPage.goto();
		await detailPage.firstReviewTile.click();
		await expect(detailPage.feedRetryButton).toBeVisible();
		await expect(detailPage.feedEmpty).toHaveCount(0);
		isDown = false;
		await detailPage.feedRetryButton.click();
		await expect(detailPage.feedDishName).toHaveText("E2E ラーメン");

		await appPage.goto(`${restaurantDetailPath()}/feed?card=ended`);
		await detailPage.feedToRestaurantButton.click();
		await detailPage.expectOpened();
		await expect(detailPage.firstReviewTile).toBeVisible();
	});
});
