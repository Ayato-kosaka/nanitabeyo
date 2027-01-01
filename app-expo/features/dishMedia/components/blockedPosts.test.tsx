// #2403 表示している投稿の投稿者をブロックしたとき、次に何を表示するか。投稿の画面（縦の一覧）と店舗の提案（カード）の両方。
import React, { act } from "react";
import TestRenderer, { type ReactTestRenderer } from "react-test-renderer";

const mockRouter = { canDismiss: jest.fn(), back: jest.fn(), replace: jest.fn() };
jest.mock("expo-router", () => ({
	get router() {
		return mockRouter;
	},
}));
jest.mock("@/hooks/useIsScreenFocusedSafely", () => ({ useIsScreenFocusedSafely: () => true }));
jest.mock("@/lib/i18n", () => ({ __esModule: true, default: { t: (key: string) => key, locale: "ja-JP" } }));
jest.mock("@/hooks/useLogger", () => ({ useLogger: () => ({ logFrontendEvent: jest.fn() }) }));
jest.mock("@/hooks/useHaptics", () => ({
	useHaptics: () => ({ lightImpact: jest.fn(), mediumImpact: jest.fn(), selectionChanged: jest.fn() }),
}));
jest.mock("@/hooks/useContentWidth", () => ({ useContentWidth: () => 390 }));
jest.mock("@expo/react-native-action-sheet", () => ({
	useActionSheet: () => ({ showActionSheetWithOptions: jest.fn() }),
}));
jest.mock("../hooks/useDishMediaActions", () => ({
	useDishMediaActions: () => ({ openInGoogleMaps: jest.fn(), shareRestaurant: jest.fn() }),
}));
const mockBackgrounds = {
	imageStates: {},
	resetImageStates: () => {},
	primeImageResourcesAround: () => {},
	getBackgroundImageState: () => ({ status: "loaded" }),
};
jest.mock("@/features/dishMedia/hooks/useDishMediaBackgroundImageResources", () => ({
	useDishMediaBackgroundImageResources: () => mockBackgrounds,
}));
jest.mock("@/features/mapMarkers", () => ({ AvatarBubbleMarker: () => null }));
jest.mock("@/components/LoadingIndicator", () => ({ LoadingIndicator: () => null }));
jest.mock("@/components/PrimaryButton", () => ({ PrimaryButton: () => null }));
jest.mock("@/components/MapView", () => {
	const ReactActual = jest.requireActual("react");
	return {
		__esModule: true,
		default: ReactActual.forwardRef((_props: unknown, ref: unknown) => {
			ReactActual.useImperativeHandle(ref, () => ({ animateToRegion: jest.fn() }));
			return null;
		}),
	};
});
jest.mock("react-native-gesture-handler", () => {
	const chain = new Proxy({}, { get: () => () => chain });
	return {
		GestureDetector: ({ children }: { children: React.ReactNode }) => children,
		Gesture: { Pan: () => chain },
	};
});
jest.mock("react-native-reanimated-carousel", () => {
	const { View } = jest.requireActual("react-native");
	return {
		Carousel: (props: { data: string[]; renderItem: (cell: { item: string; index: number }) => React.ReactNode }) => (
			<View testID="carousel" {...props}>
				{props.data.map((item, index) => (
					<View key={item}>{props.renderItem({ item, index })}</View>
				))}
			</View>
		),
	};
});
jest.mock("./DishMediaContent", () => ({ __esModule: true, default: () => null }));

import { useDishMediaEntriesStore, type NormalizedDishMediaEntry } from "@/stores/useDishMediaEntriesStore";
import DishMediaContent from "./DishMediaContent";
import DishMediaFeed from "./DishMediaFeed";
import DishMediaMap from "./DishMediaMap";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = "posts";
const entry = (id: string, userId: string) =>
	({
		dish_media: { id, user_id: userId, media_type: "image", mediaUrl: `https://example.test/${id}.jpg` },
		restaurant: { id: `s-${id}`, name: id, latitude: 35.1, longitude: 136.9, imageUrls: {} },
		dish: { id: `d-${id}`, name: "料理" },
		dishReviewIds: [],
	}) as unknown as NormalizedDishMediaEntry;
const store = () => useDishMediaEntriesStore.getState();

let tree: ReactTestRenderer;
const cells = () =>
	tree.root
		.findAll((node) => (node.type as unknown) === DishMediaContent)
		.map(({ props }) => `${props.id}${props.isActive ? "*" : ""}`);

describe.each([
	["投稿の画面", DishMediaFeed],
	["店舗の提案", DishMediaMap],
])("%s", (_name, Screen) => {
	const render = (initialIndex: number) => {
		act(() => {
			tree = TestRenderer.create(<Screen entriesKey={KEY} idType="dish_media" initialIndex={initialIndex} />);
		});
		const root = tree.root.findAll((node) => node.props?.testID === "dish-media-feed-root")[0];
		act(() => root?.props.onLayout?.({ nativeEvent: { layout: { width: 390, height: 800 } } }));
	};

	beforeEach(() => {
		jest.clearAllMocks();
		store().clearByKey();
		useDishMediaEntriesStore.setState({
			entriesByMediaId: { a: entry("a", "u1"), b: entry("b", "u2"), c: entry("c", "u3") },
			mediaIdsByKey: { [KEY]: ["a", "b", "c"] },
			deletedIds: {},
		});
	});
	afterEach(() => act(() => tree.unmount()));

	it("表示中の投稿が消えたら次の投稿を表示し、取り消すと元の投稿に戻る", () => {
		render(0);
		expect(cells()).toContain("a*");
		act(() => store().hideUserContent("u1"));
		expect(cells()).toEqual(["b*", "c"]);
		act(() => store().showUserContent("u1"));
		expect(cells()).toContain("a*");
		expect(cells()).toHaveLength(3);
	});

	it("最後の投稿が消えたら、残っている最後の投稿を表示する", () => {
		render(2);
		act(() => store().hideUserContent("u3"));
		expect(cells()).toEqual(["a", "b*"]);
	});

	it("別の投稿が消えても、表示中の投稿は変わらない", () => {
		render(1);
		act(() => store().hideUserContent("u1"));
		expect(cells()).toEqual(["b*", "c"]);
		expect(mockRouter.back).not.toHaveBeenCalled();
	});

	it.each([
		["前の画面があれば戻る", true],
		["URL で直接開いていれば、さがす画面へ移る", false],
	])("1 件も残らないとき、%s", (_case, canDismiss) => {
		mockRouter.canDismiss.mockReturnValue(canDismiss);
		render(0);
		act(() => ["u1", "u2", "u3"].forEach((userId) => store().hideUserContent(userId)));
		expect(mockRouter.back).toHaveBeenCalledTimes(canDismiss ? 1 : 0);
		expect(mockRouter.replace).toHaveBeenCalledTimes(canDismiss ? 0 : 1);
	});
});
