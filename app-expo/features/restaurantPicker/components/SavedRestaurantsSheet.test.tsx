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

	it("見出しの実寸が高くなった分だけ、シートを高くする", () => {
		const tree = render();
		const header = tree.root.findByType(TrueSheet).props.header as React.ReactElement<{
			onLayout: (event: { nativeEvent: { layout: { height: number } } }) => void;
		}>;
		// 題名 1 行（17）＋間隔（4）＋説明 2 行（34）
		act(() => header.props.onLayout({ nativeEvent: { layout: { height: 55 } } }));
		const before = smallDetent(tree);
		// 見出しをつまみの下へ送った場合（8）と、説明が 3 行になった場合（17）
		act(() => header.props.onLayout({ nativeEvent: { layout: { height: 55 + 8 } } }));
		const withTitle = smallDetent(tree);
		expect(withTitle).toBeGreaterThan(before);
		act(() => header.props.onLayout({ nativeEvent: { layout: { height: 55 + 8 + 17 } } }));
		expect(smallDetent(tree)).toBeGreaterThan(withTitle);
	});
});
