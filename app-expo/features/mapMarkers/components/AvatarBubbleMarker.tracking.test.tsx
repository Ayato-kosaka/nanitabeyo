/*
#1375（実機: 「マップの画面がすごくクラッシュする」「性能劣化が治っていない」）

**このテストが守るのは «見た目» ではなく `tracksViewChanges` の値そのもの。**

`react-native-maps` の `Marker` は children を渡すとネイティブ側でビットマップへ焼く。
`tracksViewChanges` の既定は `true` で、そのままだと Android は地図が動くあいだ中
**マーカー 1 個につき毎フレーム 1 枚**焼き直す。この地図は最大 300 ピンを置くので、
pan が重くなるだけでなくネイティブヒープを食い潰して落ちる。

⚠️ このテストが落ちたら «マップが重い / 落ちる» が再発している。
値を期待に合わせるのではなく、実装が焼き直しを止めているかを疑うこと。
理由の全文は `features/mapMarkers/hooks/useMarkerViewTracking.ts`。
*/
import React from "react";
import { Platform, StyleSheet } from "react-native";
import { act, create } from "react-test-renderer";
import { FixedColors } from "@/constants/Palette";
import { AvatarBubbleMarker } from "./AvatarBubbleMarker";
import { MARKER_TRACKING_MAX_WAIT_MS, MARKER_TRACKING_SETTLE_MS } from "../hooks/useMarkerViewTracking";

/** 素の `Marker` が受け取った props を毎レンダー記録する */
const markerProps: Record<string, unknown>[] = [];
jest.mock("@/components/MapView", () => {
	const ReactActual = jest.requireActual("react");
	const { View: RNView } = jest.requireActual("react-native");
	return {
		Marker: (props: Record<string, unknown>) => {
			markerProps.push(props);
			return ReactActual.createElement(RNView, null, props.children as React.ReactNode);
		},
	};
});

/** `onLoadEnd` を外から呼べるようにした expo-image のスタブ */
let lastOnLoadEnd: (() => void) | undefined;
jest.mock("expo-image", () => {
	const ReactActual = jest.requireActual("react");
	const { View: RNView } = jest.requireActual("react-native");
	return {
		Image: (props: { onLoadEnd?: () => void }) => {
			lastOnLoadEnd = props.onLoadEnd;
			return ReactActual.createElement(RNView, null);
		},
	};
});

const latestTracks = () => markerProps[markerProps.length - 1]?.tracksViewChanges;

/** 最初に描かれた `<View>` の `onLayout`（画像なしマーカーの «出揃った» 合図） */
const firstOnLayout = (tree: ReturnType<typeof create>): (() => void) | undefined => {
	const view = tree.root.findAll((node) => typeof node.props?.onLayout === "function")[0];
	return view?.props.onLayout;
};

describe("AvatarBubbleMarker の tracksViewChanges", () => {
	beforeEach(() => {
		jest.useFakeTimers();
		markerProps.length = 0;
		lastOnLoadEnd = undefined;
	});
	afterEach(() => {
		jest.useRealTimers();
	});

	const coordinate = { latitude: 35.68, longitude: 139.76 };

	it("マウント直後は焼き直しを許す（この間に絵が決まる）", () => {
		act(() => {
			create(<AvatarBubbleMarker coordinate={coordinate} uri="https://example.com/a.jpg" />);
		});
		expect(latestTracks()).toBe(true);
	});

	it("画像の読み込みが終わってしばらくすると焼き直しを止める", () => {
		act(() => {
			create(<AvatarBubbleMarker coordinate={coordinate} uri="https://example.com/a.jpg" />);
		});
		act(() => {
			lastOnLoadEnd?.();
		});
		// 止めるのは «少し待ってから»。直後に止めると読み込み前の絵で固定されることがある
		expect(latestTracks()).toBe(true);
		act(() => {
			jest.advanceTimersByTime(MARKER_TRACKING_SETTLE_MS);
		});
		expect(latestTracks()).toBe(false);
	});

	it("画像が無いマーカーも onLayout で焼き直しを止める（読み込み完了が来ないため）", () => {
		let tree!: ReturnType<typeof create>;
		act(() => {
			tree = create(<AvatarBubbleMarker coordinate={coordinate} />);
		});
		act(() => {
			firstOnLayout(tree)?.();
			jest.advanceTimersByTime(MARKER_TRACKING_SETTLE_MS);
		});
		expect(latestTracks()).toBe(false);
	});

	it("選択状態が変わったら焼き直しを再開する（色が変わる＝絵が変わる）", () => {
		let tree!: ReturnType<typeof create>;
		act(() => {
			tree = create(<AvatarBubbleMarker coordinate={coordinate} uri="https://example.com/a.jpg" />);
		});
		act(() => {
			lastOnLoadEnd?.();
			jest.advanceTimersByTime(MARKER_TRACKING_SETTLE_MS);
		});
		expect(latestTracks()).toBe(false);

		act(() => {
			tree.update(<AvatarBubbleMarker coordinate={coordinate} uri="https://example.com/a.jpg" isActive />);
		});
		expect(latestTracks()).toBe(true);
	});

	/*
	#1743 オーナー実機報告（お店提案）「ピンの画像が反映されていない」の原因の 1 つ。

	保険（`MARKER_TRACKING_MAX_WAIT_MS`）が先に焼き直しを止めた後で画像が届いたとき、
	一度 `true` へ戻さないと Android は焼き直さず、**読み込み前の空の白い丸が永久に貼り付く**。
	*/
	it("保険で止まった後に画像が届いたら、焼き直しを再開してから確定させる", () => {
		act(() => {
			create(<AvatarBubbleMarker coordinate={coordinate} uri="https://example.com/slow.jpg" />);
		});

		// 画像が来ないまま保険が発火する（＝この時点の絵は «空の丸»）
		act(() => {
			jest.advanceTimersByTime(MARKER_TRACKING_MAX_WAIT_MS);
		});
		expect(latestTracks()).toBe(false);

		// 遅れて画像が届いた。ここで焼き直しを許さないと絵が入れ替わらない
		act(() => {
			lastOnLoadEnd?.();
		});
		expect(latestTracks()).toBe(true);

		// 焼き直したら、また止める（毎フレーム焼き続けない）
		act(() => {
			jest.advanceTimersByTime(MARKER_TRACKING_SETTLE_MS);
		});
		expect(latestTracks()).toBe(false);
	});

	it("地図を動かしただけ（props が同じ再レンダー）では焼き直しを再開しない", () => {
		let tree!: ReturnType<typeof create>;
		act(() => {
			tree = create(<AvatarBubbleMarker coordinate={coordinate} uri="https://example.com/a.jpg" />);
		});
		act(() => {
			lastOnLoadEnd?.();
			jest.advanceTimersByTime(MARKER_TRACKING_SETTLE_MS);
		});
		act(() => {
			tree.update(<AvatarBubbleMarker coordinate={coordinate} uri="https://example.com/a.jpg" />);
		});
		expect(latestTracks()).toBe(false);
	});
});

describe("#2280 ピンの下の文字", () => {
	const coordinate = { latitude: 35.68, longitude: 139.76 };
	const os = Platform.OS;
	beforeEach(() => {
		jest.useFakeTimers();
		markerProps.length = 0;
	});
	afterEach(() => {
		Platform.OS = os;
		jest.useRealTimers();
	});

	const draw = (platform: typeof Platform.OS, label?: string) => {
		Platform.OS = platform;
		let tree!: ReturnType<typeof create>;
		act(() => {
			tree = create(<AvatarBubbleMarker coordinate={coordinate} label={label} />);
		});
		const { anchor, children } = markerProps[markerProps.length - 1] as {
			anchor: { x: number; y: number };
			children: React.ReactElement<{ style: object }>;
		};
		const { width, height } = StyleSheet.flatten(children.props.style) as { width: number; height: number };
		return {
			texts: tree.root.findAll((node) => typeof node.type === "string" && node.props.testID === "map-marker-label")
				.length,
			anchor,
			width,
			height,
			border: tree.root
				.findAll((node) => typeof node.type === "string")
				.map((node) => (StyleSheet.flatten(node.props.style) as { borderColor?: string } | undefined)?.borderColor)
				.find(Boolean),
		};
	};

	it("渡さなければ、大きさも位置も従来と同じ", () => {
		expect(draw("ios")).toEqual({
			texts: 0,
			anchor: { x: 0.5, y: 0.85 },
			width: 48,
			height: 52,
			border: FixedColors.mapMarkerSurface,
		});
	});

	it("iOS は容器を広げても、ピンの先が同じ座標を指す", () => {
		const plain = draw("ios");
		const labelled = draw("ios", "1,234円");
		expect(labelled.texts).toBe(1);
		// 丸 48・尾 5・文字の箱 49（3 行 × 15 + 上下の空き 2 ずつ）が入る
		expect(labelled.height).toBeGreaterThanOrEqual(48 + 5 + 3 * 15 + 2 * 2);
		// 幅を固定すると、長い言語で文字が欠ける
		expect(labelled.width).toBeUndefined();
		expect(labelled.anchor.y * labelled.height).toBeCloseTo(plain.anchor.y * plain.height);
	});

	it("Android はビットマップの上限で欠けるため、文字を描かず大きさも変えない。縁の色だけを変える", () => {
		const plain = draw("android");
		const labelled = draw("android", "1,234円");
		expect(labelled).toEqual({ ...plain, texts: 0, border: labelled.border });
		// 凡例の «報酬あり» と同じ色
		expect(labelled.border).toBe(FixedColors.mapMarkerLabel);
		expect(plain.border).toBe(FixedColors.mapMarkerSurface);
	});

	it("文字の箱には幅の上限を設け、語の間で折り返す（長い言語で、画面の端のピンの箱が大きく切れない）", () => {
		Platform.OS = "ios";
		let tree!: ReturnType<typeof create>;
		act(() => {
			tree = create(<AvatarBubbleMarker coordinate={coordinate} label={"Recompensa total\n¥1,234"} />);
		});
		const text = tree.root.findAll((node) => typeof node.type === "string" && node.props.testID === "map-marker-label");
		expect(text[0]!.props.numberOfLines).toBe(3);
		expect(StyleSheet.flatten(text[0]!.props.style)).toMatchObject({ maxWidth: 84 });
	});

	it("文字を描ける iOS では、縁の色を変えない", () => {
		expect(draw("ios", "1,234円").border).toBe(draw("ios").border);
	});
});
