import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";

/** 録音の終了や通信の応答のように、後から呼ばれる処理でも、最新の画面の値を読めるようにする */
export function useLatest<T>(value: T): RefObject<T> {
	const latest = useRef(value);
	useLayoutEffect(() => {
		latest.current = value;
	});
	return latest;
}

/** useState と同じ。次の描画を待たずに、最新の値を読める */
export function useLiveState<T>(initial: T) {
	const [value, setValue] = useState(initial);
	const latest = useRef(initial);
	const set = useCallback((next: T) => {
		latest.current = next;
		setValue(next);
	}, []);
	return [value, set, latest] as const;
}
