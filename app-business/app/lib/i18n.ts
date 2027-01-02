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
 * t("party", { n: 1200 }); // 1,200名（数は桁を区切る。番号は文字列で渡す）
 * ```
 *
 * 客が開くページ（face: "guest"）だけは、観光客も読むので 5 言語ある。足りない言語は英語、それも無ければ日本語。
 */
import { useCallback } from "react";
import { createExternalStore, useExternalStore } from "./externalStore";

/** 店の人の画面で選べる言語 */
export const LOCALES = ["ja", "en"] as const;
/** 客が開くページで選べる言語 */
export const GUEST_LOCALES = ["ja", "en", "zh-Hant", "zh-Hans", "ko"] as const;
export type Locale = (typeof GUEST_LOCALES)[number];
type GuestOnlyLocale = Exclude<Locale, (typeof LOCALES)[number]>;
export type MessageVars = Readonly<Record<string, string | number>>;
export type Messages<K extends string> = {
	readonly ja: Readonly<Record<K, string>>;
	readonly en: Readonly<Partial<Record<K, string>>>;
	readonly guest: Readonly<Partial<Record<GuestOnlyLocale, Readonly<Partial<Record<K, string>>>>>>;
};
export type Translate<K extends string> = (key: K, vars?: MessageVars) => string;

const STORAGE_KEY = "nb-business-locale";
/** 分けて覚える。店の人が自分の店の予約ページを英語で開いても、管理画面は日本語のまま */
const GUEST_STORAGE_KEY = "nb-guest-locale";
export type LocaleScope = "store" | "guest";

function read(key: string): string | null {
	try {
		return globalThis.localStorage?.getItem(key) ?? null;
	} catch {
		return null;
	}
}
const guestLocaleOf = (value: string | null): Locale | null => GUEST_LOCALES.find((locale) => locale === value) ?? null;

/** 端末の言語（"zh-TW" など）を、客のページの言語へ */
export function toGuestLocale(tag: string): Locale | null {
	const lower = tag.toLowerCase();
	if (/^zh-(hant|tw|hk|mo)/.test(lower)) return "zh-Hant";
	if (lower.startsWith("zh")) return "zh-Hans";
	return (["ja", "ko", "en"] as const).find((locale) => lower.startsWith(locale)) ?? null;
}
/** リンクの ?lang= → 前に選んだ言語 → 端末の言語 → 英語（日本語でも中国語でも韓国語でもない人） */
function readGuestLocale(): Locale {
	const asked = new URLSearchParams(globalThis.location?.search).get("lang");
	const chosen = guestLocaleOf(asked) ?? guestLocaleOf(read(GUEST_STORAGE_KEY));
	if (chosen) return chosen;
	for (const tag of globalThis.navigator?.languages ?? []) {
		const found = toGuestLocale(tag);
		if (found) return found;
	}
	return "en";
}

const localeStore = createExternalStore<Locale>("ja");
/** 事前に作った HTML と食い違わせないため、読み込みは画面が動き出してから行う */
export function restoreLocale(scope: LocaleScope = "store"): void {
	localeStore.set(scope === "guest" ? readGuestLocale() : read(STORAGE_KEY) === "en" ? "en" : "ja");
}
export function setLocale(locale: Locale, scope: LocaleScope = "store"): void {
	try {
		localStorage.setItem(scope === "guest" ? GUEST_STORAGE_KEY : STORAGE_KEY, locale);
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
	guest: Readonly<Partial<Record<GuestOnlyLocale, Readonly<Partial<Record<NoInfer<K>, string>>>>>> = {},
): Messages<K> {
	return { ja, en: en ?? ({} as Partial<Record<K, string>>), guest };
}

export function format<K extends string>(
	messages: Messages<K>,
	locale: Locale,
	key: K,
	vars: MessageVars = {},
): string {
	const own = locale === "ja" || locale === "en" ? undefined : messages.guest[locale]?.[key];
	const template = own ?? (locale === "ja" ? undefined : messages.en[key]) ?? messages.ja[key];
	const isEnglish = template === messages.en[key];
	return (isEnglish ? singular(template, vars) : template).replace(/\{(\w+)\}/g, (whole, name: string) =>
		name in vars ? textOf(vars[name]!) : whole,
	);
}
/** 英語の «1 guests» を «1 guest» にする。文言は複数形で書き、1 件のときだけここで単数形にする */
const COUNTED =
	/\{(\w+)\} (booking|change|condition|day|group|guest|heading|hour|item|location|minute|open|photo|post|price|row|save|seat|table|video|view)s\b(?: (still )?(have|are|need|differ)\b)?/g;
const SINGULAR_VERB = { have: "has", are: "is", need: "needs", differ: "differs" };
const singular = (template: string, vars: MessageVars) =>
	template.replace(COUNTED, (whole, name: string, noun: string, still = "", verb?: keyof typeof SINGULAR_VERB) =>
		String(vars[name]) === "1" ? `{${name}} ${noun}${verb ? ` ${still}${SINGULAR_VERB[verb]}` : ""}` : whole,
	);
/** 件数や人数は、どの画面でも 3 桁ごとに区切る。区切らない番号（予約番号・確認用の番号・年）は、文字列で渡す */
const textOf = (value: string | number) => (typeof value === "number" ? value.toLocaleString("en-US") : value);

export function useT<K extends string>(messages: Messages<K>): Translate<K> {
	const locale = useLocale();
	return useCallback((key, vars) => format(messages, locale, key, vars), [messages, locale]);
}
