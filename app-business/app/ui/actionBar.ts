const heights = new Map<HTMLElement, number>();

const publish = () => {
	const { style } = document.documentElement;
	if (heights.size === 0) style.removeProperty("--action-bar-h");
	else style.setProperty("--action-bar-h", `${Math.max(...heights.values())}px`);
};

/**
 * 画面や登録画面の下部に固定する操作の欄に ref として付ける。
 *
 * 【設計】欄の高さは、折り返しと、お断りの記録などの行の有無で変わる。決め打ちの値では、通知が操作のボタンに重なり、
 * 画面の末尾の項目が欄に隠れる。高さを --action-bar-h に出し、通知（toast.tsx）と画面の余白がこの値を使う
 */
export function trackActionBar(bar: HTMLElement | null): (() => void) | undefined {
	if (!bar || typeof ResizeObserver === "undefined") return;
	const measure = () => {
		heights.set(bar, bar.offsetHeight);
		publish();
	};
	const observer = new ResizeObserver(measure);
	observer.observe(bar);
	measure();
	return () => {
		observer.disconnect();
		heights.delete(bar);
		publish();
	};
}
