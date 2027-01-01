// #2403 店舗の投稿と、店舗が選んだ動画の全画面表示。どちらも、投稿が 1 件も無い間は投稿の一覧を描かない。
// 表示中の投稿者をブロックして 1 件も残らなくなったときに、「見つかりません」や読み込み中で止まらないことを固定する。
import React, { act } from "react";
import TestRenderer, { type ReactTestRenderer } from "react-test-renderer";

const mockRouter = { canDismiss: jest.fn(() => true), back: jest.fn(), replace: jest.fn() };
jest.mock("expo-router", () => ({
	get router() {
		return mockRouter;
	},
	useLocalSearchParams: () => ({ restaurantId: "r1" }),
}));
jest.mock("lucide-react-native", () => ({ X: () => null }));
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
jest.mock("@/lib/i18n", () => ({ __esModule: true, default: { t: (key: string) => key, locale: "ja-JP" } }));
jest.mock("@/components/LoadingIndicator", () => ({ LoadingIndicator: () => null }));
jest.mock("@/features/booking/hooks/useLeave", () => ({ useLeave: () => jest.fn() }));
let mockVideos: unknown[];
jest.mock("@/features/booking/hooks/useLoad", () => ({ useLoad: () => ({ data: mockVideos, isLoading: false }) }));
jest.mock("@/features/restaurant/hooks/useStorePage", () => ({ useStorePageApi: () => ({}) }));
const mockFetcher = jest.fn();
jest.mock("@/features/map/hooks/useRestaurantDishMediaFetcher", () => ({
	useRestaurantDishMediaFetcher: () => mockFetcher,
}));
const mockBackgrounds = { getBackgroundImageState: () => ({ status: "loaded" }) };
jest.mock("@/features/dishMedia/hooks/useDishMediaBackgroundImageResources", () => ({
	useDishMediaBackgroundImageResources: () => mockBackgrounds,
}));
jest.mock("@/features/dishMedia/components/DishMediaContent", () => ({ __esModule: true, default: () => null }));

import RestaurantFeedScreen from "@/app/[locale]/restaurant/[restaurantId]/feed";
import RestaurantVideosScreen from "@/app/[locale]/restaurant/[restaurantId]/videos";
import { useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const post = (id: string, userId: string) => ({
	dish_media: { id, user_id: userId, media_type: "image", mediaUrl: `https://example.test/${id}.jpg` },
	restaurant: { id: "r1", name: "店" },
	dish: { id: `d-${id}`, name: "料理" },
	dish_reviews: [],
});
const store = () => useDishMediaEntriesStore.getState();
let tree: ReactTestRenderer;

describe.each([
	["店舗の投稿", RestaurantFeedScreen],
	["店舗が選んだ動画", RestaurantVideosScreen],
])("%s", (_name, Screen) => {
	const open = async (...posts: ReturnType<typeof post>[]) => {
		mockVideos = posts;
		mockFetcher.mockResolvedValue({ data: posts, nextCursor: null });
		await act(async () => {
			tree = TestRenderer.create(<Screen />);
		});
	};

	beforeEach(() => {
		jest.clearAllMocks();
		mockRouter.canDismiss.mockReturnValue(true);
		store().clearByKey();
		useDishMediaEntriesStore.setState({ deletedIds: {} });
	});
	afterEach(() => act(() => tree.unmount()));

	it("1 件だけの投稿の投稿者をブロックすると、前の画面へ 1 回だけ戻る", async () => {
		await open(post("a", "u1"));
		expect(mockRouter.back).not.toHaveBeenCalled();
		act(() => store().hideUserContent("u1"));
		expect(mockRouter.back).toHaveBeenCalledTimes(1);
	});

	it("ほかの人の投稿が残っていれば、画面に留まる", async () => {
		await open(post("a", "u1"), post("b", "u2"));
		act(() => store().hideUserContent("u1"));
		expect(mockRouter.back).not.toHaveBeenCalled();
	});

	it("はじめから投稿が無いときは、戻らない", async () => {
		await open();
		expect(mockRouter.back).not.toHaveBeenCalled();
	});
});
