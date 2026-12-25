import { useContentWidth } from "@/hooks/useContentWidth";

/** 画面の左右の余白。日付の帯だけは端まで流す */
export const INSET = 16;
/** 日と日の間隔 */
export const GAP = 4;
/** 広い画面で、1 日の幅が広がりすぎないようにする */
const MAX = 72;

/** 日付の帯の 1 日の幅。6 日目が半分だけ見えるようにし、続きがあることを示す */
export function useDayWidth(): number {
	return Math.min(Math.floor((useContentWidth() - INSET) / 5.5) - GAP, MAX);
}
