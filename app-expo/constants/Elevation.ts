import { Platform, type ViewStyle } from "react-native";
import { FixedColors } from "./Palette";

/*
影の正本。使ってよいのは、地図・写真・ほかの内容の «上に重なる» もの（ダイアログと案内の吹き出しを含む）だけである。
内容を囲む箱・一覧・ボタン・入力欄には付けず、面は余白と 1px の罫線で分ける。
直書きは `scripts/assert-flat-surfaces.mjs` が止める。
*/

/** 地図・写真・ほかの内容の上に重なる操作、候補の一覧、案内の吹き出し、ダイアログ */
export const overlayShadow = {
	shadowColor: FixedColors.shadow,
	shadowOffset: { width: 0, height: 2 },
	shadowOpacity: 0.2,
	shadowRadius: 8,
	elevation: 6,
} as const;

/** 画面の下から地図に重なるシート。下端は画面の外なので、影は上へ落とす */
export const sheetShadow = {
	...overlayShadow,
	shadowOffset: { width: 0, height: -2 },
	shadowOpacity: 0.12,
	elevation: 8,
} as const;

/** 写真・動画の上に直接置く白い文字 */
export const mediaTextShadow = {
	textShadowColor: "rgba(0, 0, 0, 0.6)",
	textShadowOffset: { width: 0, height: 1 },
	textShadowRadius: 3,
} as const;

/**
 * 写真・動画の上に直接置く白いアイコン。影を、アイコンの形に付ける。
 * web の shadow* は box-shadow に変わり、枠の四角に影が付くため、filter を使う。
 * Android は elevation が四角い影になるため付けない
 */
export const mediaIconShadow: ViewStyle =
	Platform.OS === "web"
		? { filter: "drop-shadow(0px 1px 2px rgba(0, 0, 0, 0.6))" }
		: {
				shadowColor: FixedColors.shadow,
				shadowOffset: { width: 0, height: 1 },
				shadowOpacity: 0.6,
				shadowRadius: 2,
			};
