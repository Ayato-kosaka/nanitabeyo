export const CARD_HEIGHT = 100;

// カード 1 枚 + タイトル + ちょい余白分をスクリーン比から計算する
const CARD_AREA_HEIGHT = CARD_HEIGHT + 24; // カード + margin ちょい
const TITLE_AREA_HEIGHT = 40;
const TOP_PADDING = 12;
const BOTTOM_PADDING = 0;

// 使いたい見た目の高さ = 上マージン + タイトル + カード + 下マージン
export const SMALL_DETENT_HEIGHT = TOP_PADDING + TITLE_AREA_HEIGHT + CARD_AREA_HEIGHT + BOTTOM_PADDING;

export const LARGE_DETENT = 0.7;

/** 見出しの下の説明の、1 行の高さ */
export const HINT_LINE_HEIGHT = 17;
/** 上の固定の高さが前提とする、説明の行数（日本語） */
const HINT_BASE_LINES = 2;

/**
 * #2369 見出しの部分が、固定の高さの前提より何 px 高くなるかを返す。
 *
 * 文字数の多い言語では、見出しをつまみの下へ送り、説明が 3 行になる。シートの高さが固定のままでは、
 * 増えた分だけ店舗のカードが下に隠れる。端末の画素への丸めで値が動かないように、説明は行数へ直して数える。
 */
export function computeHeaderOverflow(titleClearance: number, hintHeight: number): number {
	const extraLines = Math.max(0, Math.round(hintHeight / HINT_LINE_HEIGHT) - HINT_BASE_LINES);
	return titleClearance + extraLines * HINT_LINE_HEIGHT;
}

/**
 * #1074 native で回転するとウィンドウ高さが変わりうる（web のリサイズ、Android の分割画面・
 * フリーフォーム、OS が orientation 指定を無視する大画面デバイスなど）ため、`SMALL_DETENT` を
 * モジュール評価時の固定値ではなく `useWindowDimensions()` の高さから算出する。
 */
export function computeSmallDetent(windowHeight: number, headerOverflow = 0): number {
	// windowHeight が 0 や非有限値になる瞬間があり得るので、その場合は clamp 上限をそのまま使う
	return Number.isFinite(windowHeight) && windowHeight > 0
		? Math.min((SMALL_DETENT_HEIGHT + headerOverflow) / windowHeight, 0.5)
		: 0.5;
}
