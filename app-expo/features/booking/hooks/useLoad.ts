import { useCallback, useEffect, useRef, useState } from "react";
import { isAborted } from "@/features/booking/lib/problem";

export type Loaded<T> = {
	/** 条件が変わっても、次が届くまで前の値を残す（isStale で薄くする） */
	data: T | null;
	error: unknown;
	isLoading: boolean;
	/** いま見えている値が、1 つ前の条件のもの */
	isStale: boolean;
	reload: () => void;
};

/**
 * 条件（key）が変わるたびに取り直す。前の条件の返事が後から届いても、画面へ出さない。
 *
 * @param key null の間は取りに行かない
 */
export function useLoad<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>): Loaded<T> {
	const [state, setState] = useState<{ key: string | null; data: T | null; error: unknown }>({
		key: null,
		data: null,
		error: null,
	});
	const [round, setRound] = useState(0);
	const latest = useRef(load);
	latest.current = load;

	useEffect(() => {
		if (key === null) return;
		const controller = new AbortController();
		latest
			.current(controller.signal)
			.then((data) => {
				if (!controller.signal.aborted) setState({ key, data, error: null });
			})
			.catch((error: unknown) => {
				if (controller.signal.aborted || isAborted(error)) return;
				// 読み直しの失敗で、見えている中身まで消さない
				setState((before) => ({ key, data: before.key === key ? before.data : null, error }));
			});
		return () => controller.abort();
	}, [key, round]);

	const reload = useCallback(() => {
		setState((before) => ({ ...before, error: null }));
		setRound((count) => count + 1);
	}, []);
	const isStale = state.key !== key;
	return {
		data: state.data,
		error: isStale ? null : state.error,
		isLoading: key !== null && (isStale || (state.data === null && state.error === null)),
		isStale,
		reload,
	};
}
