import { Platform, type TextStyle, type ViewStyle } from "react-native";

/** #2234 写真・動画の上の文字の影。明るい写真でも読めるように、どの画面でも同じ値を使う */
export const mediaTextShadow = {
	textShadowColor: "rgba(0, 0, 0, 0.85)",
	textShadowOffset: { width: 0, height: 1 },
	textShadowRadius: 4,
} as const satisfies TextStyle;

/** 小さいサムネイルの上の文字の影。12px 以下の文字は、広い影では輪郭がぼやける */
export const thumbnailTextShadow = { ...mediaTextShadow, textShadowRadius: 3 } as const satisfies TextStyle;

/**
 * 写真・動画の上のアイコンの影。
 * web の `shadow*` は四角い枠の影になるため、アイコンの形に沿う `filter` を使う。
 */
export const mediaIconShadow = Platform.select<ViewStyle>({
	web: { filter: "drop-shadow(0 1px 2px rgba(0, 0, 0, 0.5))" } as ViewStyle,
	default: {
		shadowColor: "#000000",
		shadowOffset: { width: 0, height: 1 },
		shadowOpacity: 0.5,
		shadowRadius: 2,
	},
});
