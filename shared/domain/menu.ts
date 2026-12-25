/**
 * #2194 メニューの決まり（正本）。店の画面の «お客さんの見え方» と、一般向けの口が同じものを使う。
 *
 * 【設計】
 * - 客に見せる値段は必ず税込。店が税抜で入れた値段は、出す瞬間の税率で直す（税率は引数で受け取る）。
 *   税率は «店内 / 持ち帰り・配達» と «酒か» で決まり、店に選ばせない。
 * - 公開は種類ごとに 1 つ。新しい «ランチ» を出したら前の «ランチ» は下がる。季節のメニューだけは並べて出せる。
 * - 売り切れは «今日だけ»（営業日が変わると自分で戻る）と «戻すまで» の 2 つ。売り切れた品も客には薄く見せる。
 * - アレルギーは «まだ調べていない» と «入っていない» を分ける。前者を «無い» と読める形で出さない。
 */
import type { TaxCategory } from "./billing";
import { applyRate, mulDiv } from "./money";
import { CENTER, type StoreImage } from "./storeImage";

export const MENU_KINDS = ["regular", "lunch", "dinner", "drink", "course", "seasonal", "takeout"] as const;
export type MenuKind = (typeof MENU_KINDS)[number];
/** 同じ種類を同時に 1 つしか出せないか */
export const isOnePerKind = (kind: MenuKind): boolean => kind !== "seasonal";

export const MENU_STATUSES = ["published", "scheduled", "draft", "past"] as const;
/** past: 前に出していた版。もう一度公開すれば戻る */
export type MenuStatus = (typeof MENU_STATUSES)[number];
export function menuStatusOf(menu: {
	isPublished: boolean;
	publishAtMs: number | null;
	lastPublishedMs: number | null;
}): MenuStatus {
	if (menu.isPublished) return "published";
	if (menu.publishAtMs !== null) return "scheduled";
	return menu.lastPublishedMs === null ? "draft" : "past";
}
/** 期間つきのメニューを、その日に客へ出すか */
export const isInPeriod = (
	menu: { validFrom: string | null; validUntil: string | null },
	serviceDate: string,
): boolean =>
	(menu.validFrom === null || menu.validFrom <= serviceDate) &&
	(menu.validUntil === null || serviceDate <= menu.validUntil);

export const MENU_LABELS = ["recommended", "popular", "new", "limited", "spicy", "vegetarian", "vegan"] as const;
export type MenuLabel = (typeof MENU_LABELS)[number];

/** 言語ごとの文の欄。日本語は列が正なので、ここには無い */
export const MENU_LANGUAGES = ["en", "zh", "ko", "es", "fr", "hi", "ar"] as const;
export type MenuLanguage = (typeof MENU_LANGUAGES)[number];
/** isDraft: 自動翻訳のまま、店舗が変更していない言語。日本語が変わったら作り直してよい */
export type Translation = { name?: string; description?: string; isDraft?: boolean };
export type Translations = Partial<Record<MenuLanguage, Translation>>;

type Translatable = { name: string; description?: string | null; translations: Translations };
/** 自動翻訳を入れてよい言語。店舗が 1 文字でも入れた言語は含めない */
export const languagesToDraft = (
	{ description, translations }: Pick<Translatable, "description" | "translations">,
	languages: readonly MenuLanguage[],
): MenuLanguage[] =>
	languages.filter((language) => {
		const known = translations[language];
		if (!known?.name && !known?.description) return true;
		return known.isDraft === true && (!known.name || (!!description && !known.description));
	});
/** 自動翻訳を、入れてよい言語にだけ入れる */
export function fillDrafts(source: Translatable, drafts: Translations): Translations {
	const filled: Translations = { ...source.translations };
	for (const language of languagesToDraft(source, MENU_LANGUAGES)) {
		const { name, description } = drafts[language] ?? {};
		if (!name) continue;
		filled[language] = { name, ...(source.description && description ? { description } : {}), isDraft: true };
	}
	return filled;
}
/**
 * 日本語の名前か説明が変わったときの翻訳。古い意味のままの自動翻訳を、客に見せ続けない。
 * `next` は一緒に送られてきた翻訳（無ければ `before` のまま）。作り直した自動翻訳は残す。
 */
export const withoutStaleDrafts = <T extends { name?: string; title?: string; isDraft?: boolean }>(
	before: Partial<Record<MenuLanguage, T>>,
	next: Partial<Record<MenuLanguage, T>> = before,
): Partial<Record<MenuLanguage, T>> => {
	const kept: Partial<Record<MenuLanguage, T>> = {};
	const text = (value: T | undefined) => JSON.stringify(Object.entries(value ?? {}).sort());
	for (const language of MENU_LANGUAGES) {
		const value = next[language];
		if (value && !(value.isDraft && text(value) === text(before[language]))) kept[language] = value;
	}
	return kept;
};

export const ALLERGEN_STATUSES = ["unchecked", "none", "listed"] as const;
export type AllergenStatus = (typeof ALLERGEN_STATUSES)[number];

// ---- 売り切れ ----

export const STOCK_STATES = ["available", "today", "until_back"] as const;
export type StockState = (typeof STOCK_STATES)[number];
export function stockOf(
	item: { isAvailable: boolean; soldOutOn: string | null },
	/** 店のいまの営業日 */
	serviceDate: string,
): StockState {
	if (!item.isAvailable) return "until_back";
	return item.soldOutOn !== null && item.soldOutOn >= serviceDate ? "today" : "available";
}
export const stockColumns = (state: StockState, serviceDate: string) => ({
	isAvailable: state !== "until_back",
	soldOutOn: state === "today" ? serviceDate : null,
});

// ---- 値段 ----

export type PriceChannel = "store" | "takeout" | "delivery";
/** 率は bp（10% = 1000） */
export type TaxToday = Readonly<Record<TaxCategory, number>>;
export const taxCategoryOf = (channel: PriceChannel, isAlcohol: boolean): TaxCategory =>
	channel === "store" || isAlcohol ? "standard" : "food";

/** 客に見せる税込の値段 */
export function guestPrice(
	amount: number | null,
	item: { priceIncludesTax: boolean; isAlcohol: boolean },
	channel: PriceChannel,
	tax: TaxToday,
): number | null {
	if (amount === null || item.priceIncludesTax) return amount;
	return amount + applyRate(amount, tax[taxCategoryOf(channel, item.isAlcohol)]);
}

export type PriceChange =
	| { kind: "add"; amount: number }
	/** 1000 = 10% 上げる。負なら下げる */
	| { kind: "rate"; bp: number }
	| { kind: "set"; amount: number };
/** まとめて値上げ・値下げ。率は roundTo 円の単位へ四捨五入する。0 円を下回らない */
export function changePrice(amount: number | null, change: PriceChange, roundTo = 1): number | null {
	if (change.kind === "set") return change.amount;
	if (amount === null) return null;
	if (change.kind === "add") return Math.max(0, amount + change.amount);
	const rate = Math.max(0, 10_000 + change.bp);
	return mulDiv([amount, rate], 10_000 * roundTo, "round") * roundTo;
}

// ---- 客に見せる形 ----

export type MenuOption = {
	kind: "size" | "addition";
	name: string;
	/** 品の値段との差 */
	priceDelta: number;
};
/** 1 品目の写真の数 */
export const MAX_MENU_PHOTOS = 10;
/** 写真の縦横比（幅 / 高さ）。一般向けアプリの投稿と同じ */
export const MENU_PHOTO_RATIO = 9 / 16;
/** 品目の写真。id は一般向けアプリの投稿（dish_media）と同じで、投稿の画面をこの ID で開ける */
export type MenuPhoto = {
	id: string;
	/** 一覧用 */
	thumbnailUrl: string;
	/** 画面いっぱいに表示する用 */
	imageUrl: string;
};
/** 店の画面が持つ 1 品。DB の 1 行と 1 対 1 */
export type MenuItem = {
	id: string;
	menuId: string;
	sectionId: string | null;
	name: string;
	description: string | null;
	priceAmount: number | null;
	takeoutPriceAmount: number | null;
	deliveryPriceAmount: number | null;
	priceCurrency: string;
	priceIncludesTax: boolean;
	isAlcohol: boolean;
	/** «時価» «1 本» «2 名様から» */
	priceNote: string | null;
	/** 表示順。先頭が一覧に表示する 1 枚 */
	photos: readonly MenuPhoto[];
	allergenStatus: AllergenStatus;
	allergens: readonly string[];
	mayContain: readonly string[];
	allergenCheckedMs: number | null;
	labels: readonly MenuLabel[];
	isSignature: boolean;
	stock: StockState;
	isHidden: boolean;
	/** 営業日の 0 時からの分。翌 1 時は 1500 */
	serveFromMinute: number | null;
	serveUntilMinute: number | null;
	translations: Translations;
	/** 料理カテゴリー。写真を一般向けアプリの店舗提案に出すときの分類。公開するメニューでは必須 */
	dishCategory: { id: string; name: string } | null;
	options: readonly MenuOption[];
	sortOrder: number;
	lockNo: number;
};
export type MenuSection = { id: string; name: string; translations: Translations; sortOrder: number };

export type PublicMenuItem = {
	id: string;
	name: string;
	description: string | null;
	/** 税込。null のときは priceNote を出し、それも無ければ «お店で確認» */
	price: number | null;
	takeoutPrice: number | null;
	deliveryPrice: number | null;
	currency: string;
	priceNote: string | null;
	photos: readonly MenuPhoto[];
	/** 先頭の写真。`photos` を読まない版の画面のために残す */
	image: StoreImage | null;
	isSoldOut: boolean;
	/** この時間だけ出す品。営業日の 0 時からの分 */
	serveFromMinute: number | null;
	serveUntilMinute: number | null;
	labels: readonly MenuLabel[];
	isSignature: boolean;
	/** status が unchecked なら «お店に確認してください» と出す。空の一覧を «入っていない» と読まない */
	allergens: {
		status: AllergenStatus;
		contains: readonly string[];
		mayContain: readonly string[];
		checkedMs: number | null;
	};
	options: readonly MenuOption[];
	/** この品の動画（dish_media の ID）。店舗が関連付けた順。再生できないものは入らない */
	videoIds: readonly string[];
};
export type PublicMenu = {
	id: string;
	kind: MenuKind;
	name: string;
	description: string | null;
	validUntil: string | null;
	/** name が null の区分は、見出しを付けずに出す */
	sections: readonly { id: string | null; name: string | null; items: readonly PublicMenuItem[] }[];
};

const localized = (
	base: { name: string; description?: string | null; translations: Translations },
	language: string,
): { name: string; description: string | null } => {
	const translated = base.translations[language as MenuLanguage];
	return {
		name: translated?.name || base.name,
		description: translated?.description || (base.description ?? null),
	};
};

const firstImageOf = ([photo]: readonly MenuPhoto[]): StoreImage | null =>
	photo
		? {
				path: photo.id,
				focal: CENTER,
				thumbUrl: photo.thumbnailUrl,
				mediumUrl: photo.imageUrl,
				fullUrl: photo.imageUrl,
			}
		: null;

export function toPublicItem(
	item: MenuItem,
	tax: TaxToday,
	language = "ja",
	videoIds: readonly string[] = [],
): PublicMenuItem {
	return {
		id: item.id,
		...localized(item, language),
		price: guestPrice(item.priceAmount, item, "store", tax),
		takeoutPrice: guestPrice(item.takeoutPriceAmount, item, "takeout", tax),
		deliveryPrice: guestPrice(item.deliveryPriceAmount, item, "delivery", tax),
		currency: item.priceCurrency,
		priceNote: item.priceNote,
		photos: item.photos,
		image: firstImageOf(item.photos),
		isSoldOut: item.stock !== "available",
		serveFromMinute: item.serveFromMinute,
		serveUntilMinute: item.serveUntilMinute,
		labels: item.labels,
		isSignature: item.isSignature,
		allergens: {
			status: item.allergenStatus,
			contains: item.allergens,
			mayContain: item.mayContain,
			checkedMs: item.allergenCheckedMs,
		},
		options: item.options.map((option) => ({
			...option,
			// 大きさ・追加の差額も、品の値段と同じ税の扱いで見せる
			priceDelta:
				option.priceDelta < 0
					? -(guestPrice(-option.priceDelta, item, "store", tax) ?? 0)
					: (guestPrice(option.priceDelta, item, "store", tax) ?? 0),
		})),
		videoIds,
	};
}

/** 並びの順に区分へ分ける。区分の無い品が先頭に来る。空の区分は出さない */
export function groupItems<T extends { sectionId: string | null; sortOrder: number }>(
	sections: readonly MenuSection[],
	items: readonly T[],
): { section: MenuSection | null; items: T[] }[] {
	const known = new Set(sections.map((section) => section.id));
	const bySection = new Map<string | null, T[]>();
	for (const item of [...items].sort((a, b) => a.sortOrder - b.sortOrder)) {
		const key = item.sectionId !== null && known.has(item.sectionId) ? item.sectionId : null;
		bySection.set(key, [...(bySection.get(key) ?? []), item]);
	}
	const ordered = [...sections].sort((a, b) => a.sortOrder - b.sortOrder);
	return [null, ...ordered].map((section) => ({ section, items: bySection.get(section?.id ?? null) ?? [] }));
}

export function toPublicMenu(
	menu: {
		id: string;
		kind: MenuKind;
		name: string;
		description: string | null;
		validUntil: string | null;
		translations: Translations;
	},
	sections: readonly MenuSection[],
	items: readonly MenuItem[],
	tax: TaxToday,
	language = "ja",
	videosOf: ReadonlyMap<string, readonly string[]> = new Map(),
): PublicMenu {
	const shown = items.filter((item) => !item.isHidden);
	return {
		id: menu.id,
		kind: menu.kind,
		...localized(menu, language),
		validUntil: menu.validUntil,
		sections: groupItems(sections, shown)
			.filter((group) => group.items.length > 0)
			.map((group) => ({
				id: group.section?.id ?? null,
				name: group.section ? localized(group.section, language).name : null,
				items: group.items.map((item) => toPublicItem(item, tax, language, videosOf.get(item.id))),
			})),
	};
}

// ---- 貼り付けて入れる ----

export type PastedLine = { kind: "section"; name: string } | { kind: "item"; name: string; price: number | null };
const HEADING = /^(?:[【［[〔■●◆▼#＃]+)\s*(.+?)\s*[】］\]〕]*$/;
const DIGITS = "([0-9０-９][0-9０-９,，]*)";
const TAX_NOTE = "\\s*(?:[(（]?税[込抜別][)）]?)?$";
/** 値段の前に区切りか ¥ があるか、後ろに 円 があるものだけ。«モルツ2» を 2 円にしない */
const PRICES = [
	new RegExp(`^(.*?)(?:[\\s　:：…・.、]+[¥￥\\\\]?|[¥￥\\\\])\\s*${DIGITS}\\s*円?${TAX_NOTE}`),
	new RegExp(`^(.*?)${DIGITS}\\s*円${TAX_NOTE}`),
];
const toDigits = (text: string) =>
	text.replace(/[０-９]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0)).replace(/[,，]/g, "");
/**
 * «唐揚げ 680» «【焼き物】» のような行の並びを、区分と品にする。
 * 値段の無い行は、値段なしの品として返す（捨てると、入っていないことに気づけない）。
 */
export function parsePastedMenu(text: string): PastedLine[] {
	return text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line): PastedLine => {
			const heading = HEADING.exec(line);
			if (heading) return { kind: "section", name: heading[1].slice(0, 100) };
			const priced = PRICES[0].exec(line) ?? PRICES[1].exec(line);
			const name = priced?.[1].trim();
			// 名前が残らない行（数字だけ）は、値段ではなく名前として扱う
			if (!priced || !name) return { kind: "item", name: line.slice(0, 100), price: null };
			const price = Number(toDigits(priced[2]));
			return Number.isSafeInteger(price) && price < 10_000_000
				? { kind: "item", name: name.slice(0, 100), price }
				: { kind: "item", name: line.slice(0, 100), price: null };
		});
}
