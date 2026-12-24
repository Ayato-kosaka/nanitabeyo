import { useEffect, useReducer } from "react";

/** 毎秒描き直す。値は描くたびに読む（覚えておくと、取り直した直後の残りが 1 秒多く出る） */
export function useNow(isRunning: boolean): number {
	const [, tick] = useReducer((count: number) => count + 1, 0);
	useEffect(() => {
		if (!isRunning) return;
		const timer = setInterval(tick, 1000);
		return () => clearInterval(timer);
	}, [isRunning]);
	return Date.now();
}
