import { test, expect } from "../../fixtures/test";
import { RestaurantDetailPage } from "../../pages/RestaurantDetailPage";
import { PRERENDER_MISS_HYDRATION_NOISE } from "../../utils/consoleNoise";
import { buildApiHeaders, findDishMediaCandidates } from "../../utils/eatenLifecycle";

/**
 * 🏪 本物の API で店舗詳細を開く（#2194）
 *
 * 店舗詳細のほかのテストは API を固定している。固定した応答は «書いた人が思っている形» なので、
 * **API が実際に返す形とずれても緑のまま**になる。ここだけは dev の API と店を使い、
 * 店を読む 4 本がどれも成功し、店名と投稿が出る所までを見る。
 *
 * 読むだけで、dev DB には書かない。Google Places も呼ばない（店は自前の表から探す）。
 */
test.describe("店舗詳細（本物の API）", () => {
	test.setTimeout(60_000);
	// 店舗詳細は prerender されない動的ルートなので、URL で直接開くと React の #418 が必ず 1 回出る
	// （理由は utils/consoleNoise.ts）。API や画像の失敗は、ここでは許容しない
	test.use({ allowedConsoleErrors: PRERENDER_MISS_HYDRATION_NOISE });

	test("実在する店を開くと、店を読む API がすべて成功し、店名と投稿が出る", async ({ appPage, request }) => {
		const [candidate] = await findDishMediaCandidates(request, await buildApiHeaders(appPage));
		const detailPage = new RestaurantDetailPage(appPage);

		const statuses = new Map<string, number>();
		const escapedId = candidate.restaurantId.replace(/[^0-9a-zA-Z-]/g, "");
		const restaurantApi = new RegExp(`/v1/restaurants/${escapedId}(/[a-z-]+)?(\\?.*)?$`);
		appPage.on("response", (response) => {
			const match = restaurantApi.exec(response.url());
			if (match && response.request().method() === "GET") statuses.set(match[1] ?? "/", response.status());
		});

		await detailPage.goto(candidate.restaurantId);
		await detailPage.expectOpened();
		await expect(detailPage.name).toHaveText(candidate.restaurantName);
		await expect(detailPage.firstReviewTile).toBeVisible();
		// 下の主ボタンは «電話があるか» が分かってから出る = profile を読み終えた印
		await expect(detailPage.callButton.or(detailPage.directionsPrimaryButton)).toBeVisible();

		await expect
			.poll(() => Object.fromEntries([...statuses].sort()))
			.toEqual({ "/": 200, "/dish-media": 200, "/opening-hours": 200, "/profile": 200 });
	});
});
