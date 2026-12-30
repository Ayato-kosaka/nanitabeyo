import { useCallback, useState } from "react";

const FOCUSABLE =
	"a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex='0']";

/**
 * 窓の本文など、中だけをスクロールする領域に付ける。キーボードだけで、本文を最後まで読めるようにする。
 *
 * 【設計】本文に選択できるものが無いと、Tab で本文に入れず、矢印のキーでスクロールできない。本文が収まらず、選択できる
 * ものも無い場合だけ、領域そのものを選択できるようにする。常に選択できるようにすると、収まっている窓でも Tab の回数が増える。
 */
export function useScrollFocus() {
	/** 領域を選択できるようにする間だけ、名前に使う窓の題の id を持つ */
	const [labelId, setLabelId] = useState<string | null>(null);
	const ref = useCallback((area: HTMLElement | null) => {
		if (!area || typeof ResizeObserver === "undefined") return;
		// 観察を始めた直後にも 1 回呼ばれる
		const sizes = new ResizeObserver(() => {
			const isStuck = area.scrollHeight > area.clientHeight && !area.querySelector(FOCUSABLE);
			setLabelId(
				isStuck ? (area.parentElement?.closest("[aria-labelledby]")?.getAttribute("aria-labelledby") ?? "") : null,
			);
		});
		const watch = () => {
			sizes.disconnect();
			for (const element of [area, ...area.children]) sizes.observe(element);
		};
		// 中身が入れ替わったとき・ボタンが無効になったときに、測り直す
		const contents = new MutationObserver(watch);
		contents.observe(area, { childList: true, subtree: true, attributeFilter: ["disabled"] });
		watch();
		return () => {
			sizes.disconnect();
			contents.disconnect();
		};
	}, []);
	return { ref, ...(labelId !== null && { tabIndex: 0, role: "group", "aria-labelledby": labelId }) };
}
