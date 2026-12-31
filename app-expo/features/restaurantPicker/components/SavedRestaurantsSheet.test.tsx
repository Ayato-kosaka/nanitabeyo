/*
#2369 「保存したお店」のシートの見出しは、つまみと同じ高さから始まる。
幅 360 のスペイン語とフランス語では、見出しが画面の中央まで届き、つまみに重なっていた。

寸法の計算は jest では動かないため、ここでは次の 2 点を確かめる。
- 見出しと、つまみの右端までの幅を 1 行に並べ、収まらない場合だけ折り返す配置になっている
- 折り返した時の高さが、シートの高さに反映される
*/
import React, { act } from "react";
import { StyleSheet } from "react-native";
import TestRenderer from "react-test-renderer";

jest.mock("@/lib/i18n", () => ({ __esModule: true, default: { t: (key: string) => key } }));
jest.mock("react-native-reanimated-carousel", () => ({ Carousel: () => null }));
jest.mock("react-native-gesture-handler", () => ({ GestureHandlerRootView: () => null }));

import { SavedRestaurantsSheet } from "./SavedRestaurantsSheet";
import { TrueSheet } from "@lodev09/react-native-true-sheet";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const render = () => {
	let tree!: TestRenderer.ReactTestRenderer;
	act(() => {
		tree = TestRenderer.create(
			<SavedRestaurantsSheet
				visible={false}
				savedRestaurants={[]}
				isLoadingSavedRestaurants={false}
				activeRestaurantId={null}
				onRestaurantCardPress={jest.fn()}
				onRestaurantReviewPress={jest.fn()}
			/>,
		);
	});
	return tree;
};
const host = (tree: TestRenderer.ReactTestRenderer, testID: string) =>
	tree.root.findAll((n) => typeof n.type === "string" && n.props.testID === testID)[0];
const layout = (node: TestRenderer.ReactTestInstance, height: number) =>
	act(() => node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 328, height } } }));
const smallDetent = (tree: TestRenderer.ReactTestRenderer) => tree.root.findByType(TrueSheet).props.detents[0];

describe("#2369 見出しがつまみに重ならない", () => {
	it("見出しと、つまみの右端までの幅が 1 行に収まらない場合だけ、つまみの高さを空ける", () => {
		const clearance = host(render(), "saved-restaurants-sheet-title-clearance");
		const style = StyleSheet.flatten(clearance.props.style);
		expect(style).toMatchObject({ flexDirection: "row", flexWrap: "wrap" });
		// 見出しは上から 8 の位置で始まり、つまみの下端は上から 12（Android は 20）にある
		expect(style.rowGap).toBeGreaterThan(4);
		// 高さを持つのは行の間隔だけ。1 行に収まる言語では、見出しの位置が変わらない
		const items = clearance.children as TestRenderer.ReactTestInstance[];
		expect(items).toHaveLength(2);
		for (const item of items) expect(StyleSheet.flatten(item.props.style).height).toBe(0);
		// 同じ見出しを 2 回読み上げない
		expect(clearance.props).toMatchObject({
			accessibilityElementsHidden: true,
			importantForAccessibility: "no-hide-descendants",
		});
	});

	it("見出しを下げた分と、増えた説明の行の分だけ、シートを高くする", () => {
		const tree = render();
		const before = smallDetent(tree);
		layout(host(tree, "saved-restaurants-sheet-title-clearance"), 0);
		layout(host(tree, "saved-restaurants-sheet-unsaved-hint"), 34);
		expect(smallDetent(tree)).toBe(before);

		layout(host(tree, "saved-restaurants-sheet-title-clearance"), 8);
		expect(smallDetent(tree)).toBeGreaterThan(before);
		const withTitle = smallDetent(tree);
		layout(host(tree, "saved-restaurants-sheet-unsaved-hint"), 51);
		expect(smallDetent(tree)).toBeGreaterThan(withTitle);
	});
});
