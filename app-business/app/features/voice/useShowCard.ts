import { useEffect, type RefObject } from "react";

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/**
 * 台帳の中で、指した予約が見える所まで動かす。
 * 台帳は見えている卓だけを描くので、まだ描かれていない予約は、1 画面ずつ下へ送って探す。
 * scrollIntoView は使わない（外側の画面まで一緒に動き、会話が見えなくなる）
 */
export function useShowCard(boxRef: RefObject<HTMLElement | null>, reservationId: string | null, isOnLedger: boolean) {
	useEffect(() => {
		if (!reservationId || !isOnLedger) return;
		let isCancelled = false;
		void (async () => {
			await nextFrame();
			const board = boxRef.current?.firstElementChild;
			if (!board) return;
			const find = () => board.querySelector(`[data-card="${CSS.escape(reservationId)}"]`);
			for (let top = 0; !find() && top < board.scrollHeight; top += board.clientHeight) {
				board.scrollTop = top;
				// スクロールの知らせで描き直されるのを待つ
				await nextFrame();
				await nextFrame();
				if (isCancelled) return;
			}
			const card = find()?.getBoundingClientRect();
			if (!card || isCancelled) return;
			const box = board.getBoundingClientRect();
			board.scrollBy({
				left: card.left - box.left - box.width / 2 + Math.min(card.width, box.width) / 2,
				top: card.top - box.top - box.height / 2,
			});
		})();
		return () => {
			isCancelled = true;
		};
	}, [boxRef, reservationId, isOnLedger]);
}
