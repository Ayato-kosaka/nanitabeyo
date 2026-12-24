import { useSyncExternalStore } from "react";

/** React の外からも書ける小さな状態。知らせ・言語・配色のように «画面のどこからでも 1 つ» のものだけに使う */
export type ExternalStore<T> = {
	get: () => T;
	set: (next: T | ((prev: T) => T)) => void;
	subscribe: (listener: () => void) => () => void;
};

export function createExternalStore<T>(initial: T): ExternalStore<T> {
	let value = initial;
	const listeners = new Set<() => void>();
	return {
		get: () => value,
		set: (next) => {
			const resolved = typeof next === "function" ? (next as (prev: T) => T)(value) : next;
			if (Object.is(resolved, value)) return;
			value = resolved;
			for (const listener of [...listeners]) listener();
		},
		subscribe: (listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}

export function useExternalStore<T>(store: ExternalStore<T>): T {
	return useSyncExternalStore(store.subscribe, store.get, store.get);
}
