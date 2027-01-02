import { useEffect, useLayoutEffect, type RefObject } from "react";
import { useLocation, useNavigationType } from "react-router";

/** 履歴の 1 件ごとの、本文の縦の位置 */
const positions = new Map<string, number>();
/** 戻った先の内容を読み込む間、元の位置に合わせ続ける時間 */
const RESTORE_MS = 1500;
const HAND = ["wheel", "touchstart", "keydown"] as const;

/**
 * 画面を移ったときの、本文の位置とフォーカス。
 *
 * 【設計】縦に動くのはブラウザの画面ではなく main なので、React Router の復元が効かない。
 * - 別の画面を開いたときは先頭から表示する。「戻る」で開いたときは、離れたときの位置に合わせる
 * - 押したリンクが前の画面と一緒に無くなると、フォーカスも失われる。そのときだけ本文へ移す
 * - 日付や絞り込み（? 以降）の変更は、同じ画面の中の操作なので動かさない
 */
export function useScreenChange(main: RefObject<HTMLElement | null>): void {
	const { key, pathname } = useLocation();
	const type = useNavigationType();
	// 描き直しと同時に外す。遅れて外すと、次の画面の位置を、離れた画面の位置として覚える
	useLayoutEffect(() => {
		const node = main.current;
		if (!node) return;
		const save = () => void positions.set(key, node.scrollTop);
		node.addEventListener("scroll", save, { passive: true });
		return () => node.removeEventListener("scroll", save);
	}, [main, key]);

	// 画面ごとの処理（受付管理の、選択した項目までの移動など）が後から効くように、先に合わせる
	useLayoutEffect(() => {
		const node = main.current;
		if (!node) return;
		const target = type === "POP" ? (positions.get(key) ?? 0) : 0;
		const until = performance.now() + RESTORE_MS;
		let frame = 0;
		const follow = () => {
			node.scrollTop = target;
			if (target - node.scrollTop > 1 && performance.now() < until) frame = requestAnimationFrame(follow);
		};
		const stop = () => cancelAnimationFrame(frame);
		follow();
		for (const name of HAND) node.addEventListener(name, stop, { passive: true });
		return () => {
			stop();
			for (const name of HAND) node.removeEventListener(name, stop);
		};
		// 画面が替わったときだけ動かす
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [main, pathname]);

	useEffect(() => {
		// 最初に開いたときは、読み上げを画面の先頭（上部バー）から始める
		if (key === "default") return;
		// 閉じる途中のメニューが、開く前の場所へフォーカスを戻すのを待つ
		const timer = setTimeout(() => {
			if (document.activeElement === document.body) main.current?.focus({ preventScroll: true });
		}, 150);
		return () => clearTimeout(timer);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [main, pathname]);
}
