export type WaitRange = { options: readonly number[]; from: number; to: number };

const STEP = 30;
/** 店の時刻がまだ分からないときの幅 */
const FALLBACK = [11 * 60, 23 * 60];

/**
 * キャンセル待ちで «来られる時間» に選べる時刻と、いま選んでいる幅。
 *
 * @param minutes その日の店の時刻（空きの有無によらない）
 * @param around 入りたかった時刻。前後 1 時間を最初の値にする
 */
export function waitRange(
	minutes: readonly number[],
	around: number,
	chosen: { from: number; to: number } | null,
): WaitRange {
	const known = minutes.length > 0 ? minutes : FALLBACK;
	const first = Math.min(...known);
	const last = Math.max(...known);
	const options: number[] = [];
	for (let minute = first; minute < last; minute += STEP) options.push(minute);
	options.push(last);
	const near = (minute: number) =>
		options.reduce((best, item) => (Math.abs(item - minute) < Math.abs(best - minute) ? item : best), first);
	const from = near(chosen?.from ?? around - 60);
	return { options, from, to: Math.max(from, near(chosen?.to ?? around + 60)) };
}
