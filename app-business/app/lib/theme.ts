import { createExternalStore, useExternalStore } from "./externalStore";

/** 配色は端末ごと。暗い店内の 1 台だけ暗くする、という使い方をするので店の設定には入れない */
export type ThemeChoice = "light" | "dark" | "auto";
export const THEME_STORAGE_KEY = "nb-business-theme";

const store = createExternalStore<ThemeChoice>("light");
export const useThemeChoice = () => useExternalStore(store);

function apply(choice: ThemeChoice) {
	const isDark = choice === "dark" || (choice === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
	document.documentElement.dataset.theme = isDark ? "dark" : "light";
}

export function restoreTheme(): () => void {
	let saved: ThemeChoice = "light";
	try {
		const value = localStorage.getItem(THEME_STORAGE_KEY);
		if (value === "dark" || value === "auto") saved = value;
	} catch {
		// 読めなければ明るい配色
	}
	store.set(saved);
	apply(saved);
	const query = matchMedia("(prefers-color-scheme: dark)");
	const onChange = () => apply(store.get());
	query.addEventListener("change", onChange);
	return () => query.removeEventListener("change", onChange);
}

export function setTheme(choice: ThemeChoice): void {
	try {
		localStorage.setItem(THEME_STORAGE_KEY, choice);
	} catch {
		// この場の表示だけ切り替える
	}
	store.set(choice);
	apply(choice);
}

/**
 * 最初の 1 枚を描く前に配色を当てる。これが無いと、暗い店内で開くたびに白く光る。
 * 事前生成の HTML にそのまま入れるので、変数を外から差し込まない。
 */
export const THEME_BOOT_SCRIPT = `(function(){try{var t=localStorage.getItem(${JSON.stringify(
	THEME_STORAGE_KEY,
)});if(t==="dark"||(t==="auto"&&matchMedia("(prefers-color-scheme: dark)").matches))document.documentElement.dataset.theme="dark"}catch(e){}})()`;
