import React, { useCallback, useState } from "react";
import { Platform, Text, View, type LayoutChangeEvent } from "react-native";

import { Env } from "@/constants/Env";

/**
 * 🧪 E2E(Detox) 専用: 地点の確認の表示（確認中・確定）が **実際に描画された順番** を、
 * Detox から読める形で残すプローブ（#1579）。
 *
 * ## なぜ必要か
 * 確認中のスピナーは、details API の応答が返るまでしか表示されない。Detox のタップは、押してから
 * 制御が戻るまでに約 400ms かかる（Android の logcat で確認）。応答がそれより速いと、試験が最初に
 * 画面を調べる時点でスピナーは消えており、正しく表示されていても «表示されなかった» と判定する。
 * 試験の側から調べる間隔を短くしても解消しないため、描画された事実をアプリの側に残す。
 *
 * 状態の変数ではなく、表示の `onLayout`（0 より大きい寸法で配置された時点）で記録する。
 * スピナーの表示を消すと記録も残らず、試験は失敗する。
 *
 * ## 本番混入防止（#1027 / #1087 と同一方式）
 * metro.config.js が、`EXPO_PUBLIC_E2E_TUTORIAL_HOOK=1` のビルド以外ではこのファイルを
 * locationConfirmationProbe.noop.tsx へ差し替える。scripts/assert-no-e2e-hook.mjs が sentinel の不在を検査する。
 */

// 【セキュリティ】本番バンドルへの混入を CI で検知するための文字列（このファイル固有であること）。
// noop 実装側には置かない
export const E2E_LOCATION_CONFIRMATION_PROBE_SENTINEL = "__E2E_LOCATION_CONFIRMATION_PROBE_HOOK__";

export type E2ELocationConfirmationProbe = {
	/** 表示の View へ渡す props。無効時は空オブジェクト */
	shownProps: (state: "confirming" | "confirmed") => { onLayout?: (event: LayoutChangeEvent) => void };
	/** Detox から読む要素。無効時は null */
	element: React.ReactElement | null;
};

const PROBE_ENABLED =
	process.env.EXPO_PUBLIC_E2E_TUTORIAL_HOOK === "1" && Platform.OS !== "web" && Env.NODE_ENV !== "production";

/** @param testID 親の testID。記録は `${testID}-confirmation-history` の Text に `confirming>confirmed` の形で出る */
export function useE2ELocationConfirmationProbe(testID: string): E2ELocationConfirmationProbe {
	void E2E_LOCATION_CONFIRMATION_PROBE_SENTINEL;
	const [history, setHistory] = useState<string[]>([]);
	const shownProps = useCallback<E2ELocationConfirmationProbe["shownProps"]>(
		(state) =>
			PROBE_ENABLED
				? {
						onLayout: ({ nativeEvent: { layout } }) => {
							if (layout.width <= 0 || layout.height <= 0) return;
							// 同じ表示のまま寸法だけが変わったときは、重ねて記録しない
							setHistory((shown) => (shown.at(-1) === state ? shown : [...shown, state]));
						},
					}
				: {},
		[],
	);
	if (!PROBE_ENABLED) return { shownProps, element: null };
	return {
		shownProps,
		element: (
			// preloadProbe と同じ配置。1×1 の絶対配置で、ほかの要素を覆わない
			<View style={{ position: "absolute", top: 0, left: 0, width: 1, height: 1, overflow: "hidden" }}>
				<Text testID={`${testID}-confirmation-history`}>{history.join(">") || "-"}</Text>
			</View>
		),
	};
}
