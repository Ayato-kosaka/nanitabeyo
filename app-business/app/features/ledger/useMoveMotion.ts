import { useLayoutEffect, useRef, type RefObject } from "react";

export type CardPosition = { id: string; left: number; top: number };

/** これより多く動いたら、まとめて動かしたか日が変わったか。1 枚ずつ目で追えないので、動かさずに置く */
const MAX_MOVING = 12;

/**
 * 札が移ったとき、前の場所から 200ms で滑らせる。どこから来たかが分かればよいので、動くのは位置だけ。
 *
 * 【設計】卓が変わると札は別の段の中に作り直されるので、CSS の transition では動かない。
 * 前の位置を覚えておき、新しい位置に置いたあとで «前の位置から» 動かす。
 */
export function useMoveMotion(
	ref: RefObject<HTMLElement | null>,
	positions: readonly CardPosition[],
	/** これが変わったら（日・倍率）、動かさずに置き直す */
	key: string,
	/** 指で運んできた札。もう新しい場所にあるので動かさない */
	dropped: RefObject<string | null>,
): void {
	const before = useRef<{ key: string; at: Map<string, CardPosition> } | null>(null);
	useLayoutEffect(() => {
		const last = before.current;
		before.current = { key, at: new Map(positions.map((position) => [position.id, position])) };
		const element = ref.current;
		if (!element || last?.key !== key || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
		const moved = positions.flatMap((position) => {
			const from = last.at.get(position.id);
			const isMoved = from && (from.top !== position.top || from.left !== position.left);
			return isMoved && position.id !== dropped.current ? [{ from, to: position }] : [];
		});
		dropped.current = null;
		if (moved.length > MAX_MOVING) return;
		for (const { from, to } of moved) {
			const card = element.querySelector<HTMLElement>(`[data-card="${CSS.escape(to.id)}"]`);
			card?.animate?.(
				[
					{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)`, zIndex: 5 },
					{ transform: "none", zIndex: 5 },
				],
				{ duration: 200, easing: "cubic-bezier(0.2, 0, 0, 1)" },
			);
		}
	}, [ref, positions, key, dropped]);
}
