// #2404 店舗詳細の料理を押して開く再生画面（`feed.tsx` に `card` を渡した場合）。
// - 店舗の価格は、店舗が登録した写真・動画の間だけ示す。投稿には、店舗が追加したものを含めて示さない
// - 読み込めないことと、表示するものが無いことを区別し、どちらにも次の操作を置く
// - `card` の無い URL（共有済みの URL など）は、これまでの店舗の投稿のまま
import type { DishCardMedia } from "@shared/contracts/dishes";
import type { GuestDish } from "@shared/domain/dishCards";
import React, { act } from "react";
import TestRenderer, { type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

const mockRouter = { canDismiss: jest.fn(() => true), back: jest.fn(), replace: jest.fn() };
let mockParams: Record<string, string> = {};
jest.mock("expo-router", () => ({
	get router() {
		return mockRouter;
	},
	useLocalSearchParams: () => mockParams,
}));
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
	useSafeAreaFrame: () => ({ x: 0, y: 0, width: 390, height: 844 }),
}));
jest.mock("@/hooks/useIsScreenFocusedSafely", () => ({ useIsScreenFocusedSafely: () => true }));
jest.mock("@/hooks/useAndroidHardwareBack", () => ({ useAndroidHardwareBack: () => {} }));
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));
jest.mock("@/hooks/useLogger", () => ({ useLogger: () => ({ logFrontendEvent: jest.fn() }) }));
jest.mock("@/hooks/useHaptics", () => ({
	useHaptics: () => ({ lightImpact: jest.fn(), mediumImpact: jest.fn(), selectionChanged: jest.fn() }),
}));
jest.mock("@/components/LoadingIndicator", () => ({ LoadingIndicator: () => null }));
const mockCallBackend = jest.fn();
const mockApi = { callBackend: mockCallBackend };
jest.mock("@/hooks/useAPICall", () => ({ useAPICall: () => mockApi }));
const mockPostsFetcher = jest.fn();
jest.mock("@/features/map/hooks/useRestaurantDishMediaFetcher", () => ({
	useRestaurantDishMediaFetcher: () => mockPostsFetcher,
}));
const mockBackgrounds = { getBackgroundImageState: () => ({ status: "loaded" }) };
jest.mock("@/features/dishMedia/hooks/useDishMediaBackgroundImageResources", () => ({
	useDishMediaBackgroundImageResources: () => mockBackgrounds,
}));
/** 投稿の中身（動画・操作）は対象外。上部に描く内容だけを出す */
jest.mock("@/features/dishMedia/components/DishMediaContent", () => {
	const { View } = jest.requireActual("react-native");
	const { useDishMediaEntriesStore } = jest.requireActual("@/stores/useDishMediaEntriesStore");
	return {
		__esModule: true,
		default: ({ id, renderHeader }: { id: string; renderHeader?: (entry: unknown) => React.ReactNode }) => (
			<View testID={`post-${id}`}>{renderHeader?.(useDishMediaEntriesStore.getState().entriesByMediaId[id])}</View>
		),
	};
});

import RestaurantFeedScreen from "@/app/[locale]/restaurant/[restaurantId]/feed";
import i18n from "@/lib/i18n";
import { useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PRICE = { amount: 780, lunch: null, currency: "JPY", isFrom: false, note: null };
const DISH = {
	id: "item",
	name: "若鶏の唐揚げ",
	description: null,
	price: PRICE,
	takeoutPrice: null,
	deliveryPrice: null,
	servingSlots: [],
	serveFromMinute: null,
	serveUntilMinute: null,
	listedUntil: null,
	isSoldOut: false,
	soldOutSlots: [],
	allergens: { status: "unchecked", contains: [], mayContain: [], checkedMs: null },
	options: [],
} as unknown as GuestDish;
type Item = DishCardMedia["items"][number];
const item = (id: string, origin: Item["origin"], name = "若鶏の唐揚げ", userId = `user-${id}`): Item =>
	({
		origin,
		name,
		price: origin === "store" ? PRICE : null,
		entry: {
			dish_media: { id, user_id: userId, media_type: "image", isStorePhoto: origin === "store" },
			restaurant: { id: "r1", name: "店" },
			dish: {
				id: "d1",
				categoryLabels: { ja: "唐揚げ" },
				priceBand: { minCents: 500, maxCents: 1000, currencyCode: "JPY" },
			},
			dish_reviews: [],
		},
	}) as unknown as Item;
const page = (items: Item[], extra: Partial<DishCardMedia> = {}) =>
	({ items, nextCursor: null, card: {}, dish: DISH, ...extra }) as DishCardMedia;

let tree: ReactTestRenderer;
const open = async () => {
	await act(async () => {
		tree = TestRenderer.create(<RestaurantFeedScreen />);
	});
	const [feed] = tree.root.findAll((node) => node.props?.testID === "dish-media-feed-root" && node.props?.onLayout);
	if (feed) act(() => feed.props.onLayout({ nativeEvent: { layout: { width: 390, height: 844 } } }));
};
const textOf = (node: ReactTestInstance | undefined): string =>
	(node?.children ?? []).map((child) => (typeof child === "string" ? child : textOf(child))).join("");
const find = (testID: string) => tree.root.findAll((node) => node.props?.testID === testID)[0];
const press = (testID: string) =>
	act(async () => {
		tree.root.findAll((node) => node.props?.testID === testID && node.props?.onPress)[0].props.onPress();
	});

beforeEach(() => {
	jest.clearAllMocks();
	i18n.locale = "ja-JP";
	mockParams = { restaurantId: "r1", card: "item-1" };
	mockRouter.canDismiss.mockReturnValue(true);
	useDishMediaEntriesStore.getState().clearByKey();
	useDishMediaEntriesStore.setState({ deletedIds: {} });
});
afterEach(() => act(() => tree.unmount()));

describe("料理の写真・動画・投稿", () => {
	it("その料理のものを API の順に表示し、価格は店舗が登録した写真の間だけ示す", async () => {
		mockCallBackend.mockResolvedValue(page([item("a", "store"), item("b", "added"), item("c", "guest")]));
		await open();
		expect(mockCallBackend.mock.calls[0]).toEqual([
			"v1/restaurants/r1/dishes/item-1/media",
			expect.objectContaining({ method: "GET", requestPayload: { lang: "ja" } }),
		]);

		expect(textOf(find("post-a"))).toBe("若鶏の唐揚げ￥780 （税込）店舗料理の詳細");
		expect(textOf(find("post-b"))).toBe("若鶏の唐揚げ店舗が追加料理の詳細");
		// お客様の投稿には、出所も価格も付けない
		expect(textOf(find("post-c"))).toBe("若鶏の唐揚げ料理の詳細");
	});

	it("「料理の詳細」で、詳しい内容のシートを開いて閉じる", async () => {
		mockCallBackend.mockResolvedValue(page([item("a", "store")]));
		await open();
		await press("restaurant-feed-dish-detail");
		expect(textOf(find("restaurant-dish-detail-sheet"))).toContain("アレルギーは店舗にご確認ください。");
		await press("restaurant-dish-detail-sheet-close");
		expect(find("restaurant-dish-detail-sheet")).toBeUndefined();
	});

	it("登録の無い種類では、種類名と、これまでどおり口コミの価格帯を示す。「料理の詳細」は出さない", async () => {
		mockCallBackend.mockResolvedValue(page([item("a", "guest", "唐揚げ")], { dish: null }));
		await open();
		expect(textOf(find("restaurant-feed-dish-name"))).toBe("唐揚げ");
		expect(find("restaurant-feed-price-band")).toBeDefined();
		expect(find("restaurant-feed-dish-detail")).toBeUndefined();
	});

	it("続きを、開いている並びの末尾に加える。続きが無ければ問い合わせない", async () => {
		mockCallBackend
			.mockResolvedValueOnce(page([item("a", "store")], { nextCursor: "a" }))
			.mockResolvedValueOnce(page([item("b", "guest")]));
		await open();
		const list = () => tree.root.findAll((node) => node.props?.onEndReached && node.props?.data)[0];
		await act(async () => list().props.onEndReached());
		expect(mockCallBackend.mock.calls[1][1].requestPayload).toEqual({ lang: "ja", cursor: "a" });
		expect(list().props.data).toEqual(["a", "b"]);
		await act(async () => list().props.onEndReached());
		expect(mockCallBackend).toHaveBeenCalledTimes(2);
	});

	it("1 件だけの投稿の投稿者をブロックすると、前の画面へ 1 回だけ戻る", async () => {
		mockCallBackend.mockResolvedValue(page([item("a", "guest", "唐揚げ", "u1")], { dish: null }));
		await open();
		expect(mockRouter.back).not.toHaveBeenCalled();
		act(() => useDishMediaEntriesStore.getState().hideUserContent("u1"));
		expect(mockRouter.back).toHaveBeenCalledTimes(1);
	});
});

describe("表示できないとき", () => {
	it("読み込めなかった場合は、理由と「再試行」を示し、押すと表示する", async () => {
		mockCallBackend.mockRejectedValueOnce({ code: "network_error" }).mockResolvedValueOnce(page([item("a", "store")]));
		await open();
		expect(find("restaurant-feed-empty")).toBeUndefined();
		expect(textOf(find("restaurant-feed-error"))).toContain("インターネットに接続されていません");
		await press("restaurant-feed-retry");
		expect(find("restaurant-feed-error")).toBeUndefined();
		expect(find("dish-media-feed-root")).toBeDefined();
	});

	it("掲載が終わった料理では、再試行ではなく、店舗の料理の一覧へ戻る操作を置く", async () => {
		mockCallBackend.mockRejectedValue({ code: "http_error", status: 404 });
		await open();
		expect(textOf(find("restaurant-feed-empty"))).toBe("表示できる写真・動画がありません。この店の料理");
		expect(find("restaurant-feed-retry")).toBeUndefined();
		await press("restaurant-feed-to-restaurant");
		expect(mockRouter.back).toHaveBeenCalledTimes(1);
	});
});

it("料理を指定しない URL では、これまでどおり店舗の投稿を表示する", async () => {
	mockParams = { restaurantId: "r1", initialIndex: "0" };
	mockPostsFetcher.mockResolvedValue({ data: [item("a", "guest").entry], nextCursor: null });
	await open();
	expect(mockCallBackend).not.toHaveBeenCalled();
	expect(find("post-a")).toBeDefined();
	// 上部は、ほかの再生画面と同じ（料理名と価格帯を DishMediaContent が描く）
	expect(find("restaurant-feed-dish-name")).toBeUndefined();
});
