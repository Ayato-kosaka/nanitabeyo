import { useEffect, useState } from "react";

const SHOW_AFTER_MS = 5_000;

/** 短い瞬断で画面を切り替えない。5 秒続いたら true になる */
export function useSettledDown(isDown: boolean, sinceMs: number): boolean {
	const [isShown, setIsShown] = useState(false);
	useEffect(() => {
		if (!isDown) {
			setIsShown(false);
			return;
		}
		const timer = setTimeout(() => setIsShown(true), Math.max(0, sinceMs + SHOW_AFTER_MS - Date.now()));
		return () => clearTimeout(timer);
	}, [isDown, sinceMs]);
	return isShown;
}
