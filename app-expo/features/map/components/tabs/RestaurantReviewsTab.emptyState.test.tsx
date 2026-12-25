// #1264 店舗詳細の «みんなの投稿» タブが空のときに何を出すか。
//
// ⚠️ **ここが無いと «見出しの下が真っ白» になる。** 本番の自社 UGC は 90 日で 21 件しか
// 無く（#1264 の実測）、ほとんどの店でこのタブは空である。それでもこのタブは
// **1 度も «レビューなし» の面を描いていなかった**。#1264 の完了条件
// «レビュー、または適切な「レビューなし」状態を表示できる» はここのことである。
//
// 固定するのは 3 点。
//   1. 取り終えて 0 件のときだけ «まだ投稿がありません» を出す
//      （読み込み中に出すと、取れているのに «無い» と読ませる）
//   2. 失敗したときは **空と別の面**を出す（通信が落ちただけなのに «投稿が無い» と読ませない）
//   3. 空の面に **投稿ボタンを置かない**（#1629 でオーナーが «写真・動画を投稿» を
//      この画面から外し、投稿は «食べたを記録» へ 1 本化すると決めている）
import React from "react";
import { View } from "react-native";
import TestRenderer, { type ReactTestRenderer } from "react-test-renderer";

jest.mock("@/lib/i18n", () => ({ __esModule: true, default: { t: (key: string) => key, locale: "ja-JP" } }));
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/components/LoadingIndicator", () => ({ LoadingIndicator: () => null }));
jest.mock("@/components/ImageCardGrid", () => ({ ImageCard: () => null }));
jest.mock("@/components/DishRating", () => ({ DishRating: () => null }));
jest.mock("../../hooks/useRestaurantDishMediaFetcher", () => ({
	useRestaurantDishMediaFetcher: () => jest.fn(),
}));

/** ストアが返す «この画面ぶん» の状態。各テストが差し替える */
let mockStoreState = { ids: [] as string[], isLoading: false, hasFetchedInitial: false, error: null as unknown };
const mockEntries: Record<string, unknown> = {};
const fetchInitialByKey = jest.fn();
jest.mock("@/stores/useDishMediaEntriesStore", () => {
	const inner = {
		clearByKey: jest.fn(),
		fetchInitialByKey: jest.fn(),
		fetchMoreByKey: jest.fn(),
	};
	const hook = (selector?: (s: unknown) => unknown) => {
		// `s.fetchInitialByKey` のような «関数の取り出し» にはその関数を、
		// selectIdsByKey 経由の呼び出しには状態を返す
		if (typeof selector === "function") {
			const value = selector(inner);
			if (typeof value === "function") return value;
		}
		return mockStoreState;
	};
	return {
		useDishMediaEntriesStore: Object.assign(hook, { getState: () => inner }),
		selectIdsByKey: () => () => mockStoreState,
		selectEntryByMediaId: (id: string) => () => mockEntries[id] ?? null,
	};
});

import { RestaurantReviewsTab } from "./RestaurantReviewsTab";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const render = (props: Partial<React.ComponentProps<typeof RestaurantReviewsTab>> = {}) => {
	let renderer!: ReactTestRenderer;
	TestRenderer.act(() => {
		renderer = TestRenderer.create(
			<RestaurantReviewsTab
				restaurantId="r-1"
				onItemPress={jest.fn()}
				listHeader={<React.Fragment />}
				tabBar={<React.Fragment />}
				{...props}
			/>,
		);
	});
	return renderer;
};

const exists = (renderer: ReactTestRenderer, testID: string) =>
	renderer.root.findAll((node) => node.props?.testID === testID).length > 0;

beforeEach(() => {
	fetchInitialByKey.mockClear();
	mockStoreState = { ids: [], isLoading: false, hasFetchedInitial: false, error: null };
});

describe("RestaurantReviewsTab の空の面（#1264）", () => {
	it("取り終えて 0 件なら «まだ投稿がありません» を出す", () => {
		mockStoreState = { ids: [], isLoading: false, hasFetchedInitial: true, error: null };
		const renderer = render();
		expect(exists(renderer, "restaurant-reviews-empty")).toBe(true);
	});

	it("⚠️ まだ取り終えていないうちは出さない（取れているのに «無い» と読ませない）", () => {
		mockStoreState = { ids: [], isLoading: false, hasFetchedInitial: false, error: null };
		const renderer = render();
		expect(exists(renderer, "restaurant-reviews-empty")).toBe(false);
	});

	it("⚠️ 読み込み中も出さない", () => {
		mockStoreState = { ids: [], isLoading: true, hasFetchedInitial: true, error: null };
		const renderer = render();
		expect(exists(renderer, "restaurant-reviews-empty")).toBe(false);
	});

	it("⚠️ 何を並べるかが決まっていないうちは出さない（#2235。空の表示が一瞬だけ見えるのを防ぐ）", () => {
		mockStoreState = { ids: [], isLoading: false, hasFetchedInitial: true, error: null };
		expect(exists(render({ isPending: true }), "restaurant-reviews-empty")).toBe(false);
	});

	it("登録した料理がある店舗では、投稿が 0 件でも出さない（#2235）", () => {
		mockStoreState = { ids: [], isLoading: false, hasFetchedInitial: true, error: null };
		const dishRows = () => [{ key: "cards", element: <View testID="cards" /> }];
		const renderer = render({ dishRows });
		expect(exists(renderer, "cards")).toBe(true);
		expect(exists(renderer, "restaurant-reviews-empty")).toBe(false);
		expect(exists(render({ dishRows: () => [] }), "restaurant-reviews-empty")).toBe(true);
	});

	it("投稿を取得できなくても、登録した料理は表示し、その下に再試行を出す。押すと、ほかの内容も取得し直す（#2235）", () => {
		mockStoreState = { ids: [], isLoading: false, hasFetchedInitial: false, error: "boom" };
		const onRefresh = jest.fn();
		const renderer = render({ dishRows: () => [{ key: "cards", element: <View testID="cards" /> }], onRefresh });
		expect(exists(renderer, "cards")).toBe(true);
		TestRenderer.act(() => renderer.root.findAllByProps({ testID: "restaurant-reviews-retry" })[0]!.props.onPress());
		expect(onRefresh).toHaveBeenCalledTimes(1);
	});

	it("⚠️ 失敗したときは空と別の面を出す（通信が落ちただけなのに «投稿が無い» と読ませない）", () => {
		mockStoreState = { ids: [], isLoading: false, hasFetchedInitial: false, error: "boom" };
		const renderer = render();
		expect(exists(renderer, "restaurant-reviews-error")).toBe(true);
		expect(exists(renderer, "restaurant-reviews-empty")).toBe(false);
		expect(exists(renderer, "restaurant-reviews-retry")).toBe(true);
	});

	it("⚠️ 空の面に投稿ボタンを置かない（#1629 のオーナー判断）", () => {
		mockStoreState = { ids: [], isLoading: false, hasFetchedInitial: true, error: null };
		const renderer = render();
		const text = renderer.root
			.findAll(() => true)
			.flatMap(({ props }) => [props.testID, props.children, props.accessibilityLabel])
			.filter((value) => typeof value === "string")
			.join("\n");
		expect(text).toContain("restaurant-reviews-empty");
		// 投稿系の導線に使われている testID / キーが 1 つも出ていないこと
		expect(text).not.toContain("restaurant-detail-post");
		expect(text).not.toContain("Restaurant.detail.postReview");
		expect(text).not.toContain("dish-category");
	});

	it("1 件でもあれば空の面を出さない", () => {
		mockStoreState = { ids: ["m-1"], isLoading: false, hasFetchedInitial: true, error: null };
		const renderer = render();
		expect(exists(renderer, "restaurant-reviews-empty")).toBe(false);
	});

	it("⚠️ 店舗が登録した写真は並べない。押したときに渡す位置は、除いた後の並びで数える（#2235）", () => {
		const entryOf = (id: string, isStorePhoto: boolean) => ({
			dish: { categoryLabels: {}, averageRating: 0, reviewCount: 0 },
			dish_media: { id, isStorePhoto, thumbnailImageUrl: `https://cdn/${id}`, sponsorship: null },
		});
		Object.assign(mockEntries, { s1: entryOf("s1", true), p1: entryOf("p1", false) });
		const onItemPress = jest.fn();
		mockStoreState = { ids: ["s1", "p1"], isLoading: false, hasFetchedInitial: true, error: null };
		const tiles = render({ onItemPress }).root.findAll((node) => node.props?.testID === "restaurant-review-tile");
		expect(tiles).toHaveLength(1);
		tiles[0]!.props.onPress();
		// 押した先の全画面の表示も、同じ規則で除いて並べる（guestPosts）。位置が 1 つでもずれると、別の投稿が開く
		expect(onItemPress).toHaveBeenCalledWith(0, "p1");

		mockStoreState = { ids: ["s1"], isLoading: false, hasFetchedInitial: true, error: null };
		expect(exists(render(), "restaurant-reviews-empty")).toBe(true);
	});
});
