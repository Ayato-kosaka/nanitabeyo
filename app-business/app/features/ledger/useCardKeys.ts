import { useCallback, useRef, type KeyboardEvent, type RefObject } from "react";
import type { CardPosition } from "./useMoveMotion";

const DIRECTIONS = {
	ArrowRight: "right",
	ArrowLeft: "left",
	ArrowDown: "down",
	ArrowUp: "up",
} as const;
export type Direction = (typeof DIRECTIONS)[keyof typeof DIRECTIONS];

/** 左右は同じ段の前後の予約、上下は隣の段で時刻が最も近い予約。無ければ null */
export function neighborOf(positions: readonly CardPosition[], id: string, to: Direction): CardPosition | null {
	const from = positions.find((position) => position.id === id);
	if (!from) return null;
	const isForward = to === "right" || to === "down";
	const [main, cross] = to === "right" || to === "left" ? (["left", "top"] as const) : (["top", "left"] as const);
	let best: CardPosition | null = null;
	let bestCost: readonly [number, number] = [Infinity, Infinity];
	for (const position of positions) {
		const ahead = (position[main] - from[main]) * (isForward ? 1 : -1);
		const aside = Math.abs(position[cross] - from[cross]);
		if (ahead <= 0 || (main === "left" && aside > 0)) continue;
		if (ahead < bestCost[0] || (ahead === bestCost[0] && aside < bestCost[1])) {
			best = position;
			bestCost = [ahead, aside];
		}
	}
	return best;
}

/**
 * 矢印キーで予約から予約へ移る。300 件を Tab で送らずに済むよう、Tab で止まるのは表の 1 か所とする。
 * 画面の外の段は描画していないため、先にスクロールしてから焦点を移す。
 */
export function useCardKeys(
	scrollRef: RefObject<HTMLElement | null>,
	positions: readonly CardPosition[],
	selectedId: string | null,
	size: { labelWidth: number; headHeight: number; bandHeight: number; cardHeight: number },
) {
	const lastRef = useRef<string | null>(null);
	const { labelWidth, headHeight, bandHeight, cardHeight } = size;
	return useCallback(
		(event: KeyboardEvent<HTMLElement>) => {
			const direction = DIRECTIONS[event.key as keyof typeof DIRECTIONS];
			const root = scrollRef.current;
			if (!direction || !root || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			const current = (event.target as HTMLElement).closest<HTMLElement>("[data-card]")?.dataset.card;
			if (!current && event.target !== event.currentTarget) return;
			const isInView = ({ left, top }: CardPosition) =>
				left >= root.scrollLeft &&
				left + labelWidth < root.scrollLeft + root.clientWidth &&
				(top < bandHeight || top >= root.scrollTop + bandHeight) &&
				headHeight + top + cardHeight <= root.scrollTop + root.clientHeight;
			const next = current
				? neighborOf(positions, current, direction)
				: (positions.find(({ id }) => id === (selectedId ?? lastRef.current)) ??
					positions.find(isInView) ??
					positions[0] ??
					null);
			// 予約が無い方向では、表のスクロールに任せる
			if (!next) return;
			event.preventDefault();
			lastRef.current = next.id;
			if (!isInView(next)) {
				const isInBand = next.top < bandHeight;
				root.scrollTo({
					left: Math.max(0, next.left - (root.clientWidth - labelWidth) / 3),
					...(isInBand ? {} : { top: Math.max(0, next.top - bandHeight - (root.clientHeight - bandHeight) / 3) }),
				});
			}
			const focus = (triesLeft: number) => {
				const card = root.querySelector<HTMLElement>(`[data-card="${next.id}"]`);
				if (card) card.focus({ preventScroll: true });
				else if (triesLeft > 0) requestAnimationFrame(() => focus(triesLeft - 1));
			};
			focus(10);
		},
		[scrollRef, positions, selectedId, labelWidth, headHeight, bandHeight, cardHeight],
	);
}
