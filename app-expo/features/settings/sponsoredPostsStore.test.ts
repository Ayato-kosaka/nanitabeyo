/**
 * #2280 設定「広告を含む」が守ること。
 *
 * - 既定はオン。オンのときの検索の条件は、従来と 1 つも変わらない
 * - オフにすると、検索は «PR» の投稿を除くよう依頼し、店舗の投稿の一覧からも除く
 * - 除いた結果が空のページは飛ばし、続きの投稿を表示する
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { act } from "react";
import TestRenderer from "react-test-renderer";
import { createElement } from "react";
import { useRestaurantDishMediaFetcher } from "@/features/map/hooks/useRestaurantDishMediaFetcher";
import { loadIncludesSponsored, setIncludesSponsored } from "@/features/settings/sponsoredPostsStore";
import { createDishItemsForCategory } from "@/lib/dishMediaSearch";

const mockCallBackend = jest.fn();
jest.mock("@/hooks/useAPICall", () => ({ useAPICall: () => ({ callBackend: mockCallBackend }) }));

const post = (id: string, isSponsored = false) => ({
	dish_media: { id, sponsorship: isSponsored ? { sponsorName: null, reasons: [] } : null },
	restaurant: { google_place_id: id },
});
const search = async () => {
	mockCallBackend.mockResolvedValue([post("a")]);
	await createDishItemsForCategory({
		callBackend: mockCallBackend,
		categoryId: "c",
		categoryName: "c",
		latitude: 35,
		longitude: 139,
		searchLocationLanguageCode: "ja",
		searchResultRestaurantsNumber: 5,
	});
	return mockCallBackend.mock.calls[0][1].requestPayload as object;
};
const openFetcher = () => {
	let fetcher!: ReturnType<typeof useRestaurantDishMediaFetcher>;
	const Probe = () => {
		fetcher = useRestaurantDishMediaFetcher("r");
		return null;
	};
	act(() => {
		TestRenderer.create(createElement(Probe));
	});
	return fetcher;
};

beforeEach(async () => {
	mockCallBackend.mockReset();
	await setIncludesSponsored(true);
});

it("既定はオンで、検索の条件に何も足さない", async () => {
	await AsyncStorage.clear();
	expect(await loadIncludesSponsored()).toBe(true);
	expect(await search()).not.toHaveProperty("excludesSponsored");
});

it("オフにすると、検索の結果から «PR» の投稿を除く", async () => {
	await setIncludesSponsored(false);
	expect(await search()).toMatchObject({ excludesSponsored: true });
});

it("オフにすると、店舗の投稿の一覧から «PR» の投稿を除き、空になったページは次のページで補う", async () => {
	const pages = [
		{ data: [post("pr1", true)], nextCursor: "2" },
		{ data: [post("pr2", true), post("a")], nextCursor: "3" },
	];
	mockCallBackend.mockResolvedValueOnce(pages[0]).mockResolvedValueOnce(pages[1]);
	await setIncludesSponsored(false);
	expect(await openFetcher()({})).toEqual({ data: [post("a")], nextCursor: "3" });

	mockCallBackend.mockResolvedValueOnce(pages[0]);
	await setIncludesSponsored(true);
	expect(await openFetcher()({})).toEqual(pages[0]);
});
