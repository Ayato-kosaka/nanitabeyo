/**
 * #2197 文言。日本語が正で、英語は入っている分だけ使う（無ければ日本語を出す）。
 *
 * 【設計】文言は画面の隣の messages.ts に置く。1 つの大きな JSON にすると、並行で作る全員が
 * 同じファイルを触り、開かない画面の文言まで最初に読み込む。キーは型で検査されるので、
 * 文字列を組み立てて作らない（消したつもりの文言が残っても気づけなくなる）。
 *
 * ```ts
 * const messages = defineMessages({ title: "予約を入れる", party: "{n}名" }, { title: "Add a reservation" });
 * const t = useT(messages);
 * t("party", { n: 4 });
 * ```
 */
import { useCallback } from "react";
import { createExternalStore, useExternalStore } from "./externalStore";

export const LOCALES = ["ja", "en"] as const;
export type Locale = (typeof LOCALES)[number];
export type MessageVars = Readonly<Record<string, string | number>>;
export type Messages<K extends string> = {
	readonly ja: Readonly<Record<K, string>>;
	readonly en: Readonly<Partial<Record<K, string>>>;
};
export type Translate<K extends string> = (key: K, vars?: MessageVars) => string;

const STORAGE_KEY = "nb-business-locale";

function readLocale(): Locale {
	try {
		const saved = globalThis.localStorage?.getItem(STORAGE_KEY);
		return saved === "en" ? "en" : "ja";
	} catch {
		return "ja";
	}
}

const localeStore = createExternalStore<Locale>("ja");
/** 事前に作った HTML と食い違わせないため、読み込みは画面が動き出してから行う */
export function restoreLocale(): void {
	localeStore.set(readLocale());
}
export function setLocale(locale: Locale): void {
	try {
		localStorage.setItem(STORAGE_KEY, locale);
	} catch {
		// 保存できない端末でも、この場の表示は切り替える
	}
	localeStore.set(locale);
}
export const getLocale = localeStore.get;
export const useLocale = () => useExternalStore(localeStore);

export function defineMessages<K extends string>(
	ja: Readonly<Record<K, string>>,
	en?: Readonly<Partial<Record<NoInfer<K>, string>>>,
): Messages<K> {
	return { ja, en: en ?? ({} as Partial<Record<K, string>>) };
}

export function format<K extends string>(
	messages: Messages<K>,
	locale: Locale,
	key: K,
	vars: MessageVars = {},
): string {
	const template = (locale === "en" ? messages.en[key] : undefined) ?? messages.ja[key];
	return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

export function useT<K extends string>(messages: Messages<K>): Translate<K> {
	const locale = useLocale();
	return useCallback((key, vars) => format(messages, locale, key, vars), [messages, locale]);
}
