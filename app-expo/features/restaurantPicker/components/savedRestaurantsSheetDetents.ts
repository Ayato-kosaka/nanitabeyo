export const CARD_HEIGHT = 100;

/** 見出しから店舗の行まで（container の上 12、carouselWrapper の上 4、行の上 12） */
const CARD_TOP = 12 + 4 + 12;
/** 店舗の行の下に見せる余白。行の下端にある「写真・動画を投稿」が、画面の下端に付かないようにする */
const CARD_BOTTOM = 16;

export const HEADER_MARGIN = 8;
/** 見出し（題名 1 行と、案内 2 行）の高さの見込み。案内の行数は言語と幅で変わるため、描いた後は測った値を使う */
export const HEADER_HEIGHT_ESTIMATE = HEADER_MARGIN + 17 + 4 + 34 + HEADER_MARGIN;

/** 閉じているときのシートの高さ。店舗 1 件の行の全体が見える */
export const smallDetentHeight = (headerHeight = HEADER_HEIGHT_ESTIMATE): number =>
	headerHeight + CARD_TOP + CARD_HEIGHT + CARD_BOTTOM;

export const LARGE_DETENT = 0.7;

/**
 * #1074 native で回転するとウィンドウ高さが変わりうる（web のリサイズ、Android の分割画面・
 * フリーフォーム、OS が orientation 指定を無視する大画面デバイスなど）ため、`SMALL_DETENT` を
 * モジュール評価時の固定値ではなく `useWindowDimensions()` の高さから算出する。
 */
export function computeSmallDetent(windowHeight: number, headerHeight?: number): number {
	// windowHeight が 0 や非有限値になる瞬間があり得るので、その場合は clamp 上限をそのまま使う
	return Number.isFinite(windowHeight) && windowHeight > 0
		? Math.min(smallDetentHeight(headerHeight) / windowHeight, 0.5)
		: 0.5;
}
