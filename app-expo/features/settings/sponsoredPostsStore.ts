/*
このファイルの責務
- 設定「広告を含む」（«PR» の表示がある投稿を、検索の結果と店舗の投稿の一覧に含めるか）の正本。既定はオン。

#2280 【設計】hapticsSettingsStore.ts と同じ、モジュールの値 + AsyncStorage の形に揃える。
オフにしても並び順は変わらない。«PR» の投稿を除くだけである。
*/
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useSyncExternalStore } from "react";

const STORAGE_KEY = "includes_sponsored_posts_v1";

let isIncluded = true;
let loading: Promise<boolean> | null = null;
const listeners = new Set<() => void>();
const apply = (next: boolean) => {
	isIncluded = next;
	for (const listener of listeners) listener();
	return next;
};

/** 端末から読む。読めないときは、既定（含む）にする */
export const loadIncludesSponsored = (): Promise<boolean> =>
	(loading ??= AsyncStorage.getItem(STORAGE_KEY).then(
		(value) => apply(value !== "false"),
		(error) => {
			console.error("Failed to load the sponsored posts setting:", error);
			return apply(true);
		},
	));

/** 保存に失敗しても、起動している間はこの値で動く */
export const setIncludesSponsored = async (next: boolean): Promise<void> => {
	loading = Promise.resolve(apply(next));
	try {
		await AsyncStorage.setItem(STORAGE_KEY, String(next));
	} catch (error) {
		console.error("Failed to save the sponsored posts setting:", error);
	}
};

const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};
const read = () => isIncluded;

export function useIncludesSponsored(): boolean {
	const value = useSyncExternalStore(subscribe, read, read);
	useEffect(() => {
		void loadIncludesSponsored();
	}, []);
	return value;
}
