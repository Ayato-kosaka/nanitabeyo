/** #2242 グラフの縦の目盛り。読みやすい数（1・2・2.5・5 …）に切り上げる */
const STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
/** 濃淡の段階は 5 つしか無い。上の段が余らないよう細かく刻み、5 倍しても端数の出ない数にする */
const HEAT_STEPS = [1, 1.2, 1.4, 1.6, 1.8, 2, 2.4, 3, 3.6, 4, 5, 6, 7, 8, 9, 10];

export function niceStep(value: number, steps: readonly number[] = STEPS): number {
	if (value <= 0) return 1;
	const power = 10 ** Math.floor(Math.log10(value));
	return (steps.find((step) => step * power >= value) ?? 10) * power;
}

/** 最大の棒が目盛りの上端に接すると、値の表示と目盛線が重なる。上に 1 割の余白を残す */
const HEADROOM = 0.9;
/** 0 から始まる目盛り。4・5・3 分割のうち、上の余りがいちばん小さいもの。件数は整数で刻み、割合は 100 で止める */
export function ticksOf(peak: number, isInteger: boolean): number[] {
	const max = isInteger ? peak / HEADROOM : Math.max(peak, Math.min(peak / HEADROOM, 100));
	let best: { step: number; top: number } | null = null;
	for (const count of [4, 5, 3]) {
		const step = isInteger ? Math.max(1, Math.ceil(niceStep(max / count))) : niceStep(max / count);
		if (!best || step * count < best.top * 0.999) best = { step, top: step * count };
	}
	const { step } = best!;
	return Array.from({ length: Math.ceil(max / step - 1e-9) + 1 }, (_, index) => Number((step * index).toFixed(6)));
}

/** 濃淡の段階。0 は «0 名»、1〜5 が濃さ */
export const heatStep = (max: number) => niceStep(Math.max(1, max) / 5, HEAT_STEPS);
export const heatLevel = (value: number, step: number) => (value <= 0 ? 0 : Math.min(5, Math.ceil(value / step)));
