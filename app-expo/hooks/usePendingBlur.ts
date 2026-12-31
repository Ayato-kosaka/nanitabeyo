import { useCallback, useEffect, useMemo, useRef } from "react";

/**
 * 候補つきの入力欄で、遅れて行う «フォーカスを外す・候補を閉じる» の予約を 1 件だけ持つ。
 *
 * 【設計】候補を選んだ後の blur も、blur の後に候補を閉じる処理も、押下の成立を待つために遅らせている。
 * その間に利用者が入力をやり直すと、予約が後から実行されてフォーカスが外れ、候補が表示されなくなる。
 * 再フォーカス・クリア・入力のどれでも `cancel` を呼ぶこと（入力欄がフォーカスを持ったままだと、
 * `focus()` を呼んでも onFocus は発火しない）。
 */
export function usePendingBlur() {
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const cancel = useCallback(() => {
		if (timer.current) clearTimeout(timer.current);
		timer.current = null;
	}, []);
	const schedule = useCallback(
		(action: () => void, delayMs: number) => {
			cancel();
			timer.current = setTimeout(() => {
				timer.current = null;
				action();
			}, delayMs);
		},
		[cancel],
	);
	useEffect(() => cancel, [cancel]);
	return useMemo(() => ({ schedule, cancel }), [schedule, cancel]);
}
