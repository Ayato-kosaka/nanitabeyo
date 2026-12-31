/**
 * #2194 / #2246 店舗が登録する料理の規則（正本）。店舗向けの画面の «お客様への表示» と、一般向けの API が同じものを使う。
 *
 * 【設計】
 * - お客様に見せる価格は必ず税込。店舗が税抜で入れた価格は、表示する時点の税率で計算する（税率は引数で受け取る）。
 *   税率は «店内 / 持ち帰り・配達» と «酒類か» で決まり、店舗に選択させない。
 * - 公開・掲載期間・提供の時間帯は料理ごとに持つ（#2246）。掲載中かは読み取り時に判定し、定期処理で切り替えない。
 * - 店内の価格は昼と夜で変えられる。昼の価格が無い料理は、昼も夜と同じ価格とする。昼と夜のどちらの価格かは
 *   priceAt だけで決め、列（priceAmount・lunchPriceAmount）を直接表示しない。
 * - 売り切れは «本日売り切れ»（営業日が変わると自動で解除）と «解除するまで» の 2 つ。本日売り切れは昼と夜に分けられる。
 * - アレルギーは «未確認» と «使用していない» を分ける。未確認を «使用していない» と読める形で表示しない。
 * - 1 枚の表示と並び順は dishCards.ts にある。
 */
import type { TaxCategory } from "./billing";
import { applyRate, mulDiv } from "./money";
import { cutText } from "./storableText";

// ---- 公開・掲載期間・提供の時間帯 ----

/** 提供の時間帯。空の一覧は «終日» */
export const SERVING_SLOTS = ["lunch", "dinner"] as const;
export type ServingSlot = (typeof SERVING_SLOTS)[number];
/** 料理を提供する時間帯。店舗が全体を止めている時間帯（pausedSlots）は含めない */
export const servedSlots = (
	servingSlots: readonly ServingSlot[],
	pausedSlots: readonly ServingSlot[] = [],
): ServingSlot[] =>
	SERVING_SLOTS.filter(
		(slot) => (servingSlots.length === 0 || servingSlots.includes(slot)) && !pausedSlots.includes(slot),
	);

export type Listing = { isPublished: boolean; listedFrom: string | null; listedUntil: string | null };
/** listed: 掲載中 / upcoming: 掲載開始日の前 / ended: 掲載終了日の後 / unpublished: 非公開 */
export const LISTING_STATES = ["listed", "upcoming", "ended", "unpublished"] as const;
export type ListingState = (typeof LISTING_STATES)[number];
export function listingOf(item: Listing, /** 店舗の営業日 */ serviceDate: string): ListingState {
	if (!item.isPublished) return "unpublished";
	if (item.listedFrom !== null && serviceDate < item.listedFrom) return "upcoming";
	return item.listedUntil !== null && item.listedUntil < serviceDate ? "ended" : "listed";
}

export const MENU_LABELS = ["recommended", "popular", "new", "limited", "spicy", "vegetarian", "vegan"] as const;
export type MenuLabel = (typeof MENU_LABELS)[number];

/** 言語ごとの文の欄。日本語は列が正なので、ここには無い */
export const MENU_LANGUAGES = ["en", "zh", "ko", "es", "fr", "hi", "ar"] as const;
export type MenuLanguage = (typeof MENU_LANGUAGES)[number];
/** isDraft: 自動翻訳のまま、店舗が変更していない言語。日本語が変わったら翻訳をやり直してよい */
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
 * 日本語の名前か説明が変わったときの翻訳。変更前の意味の自動翻訳を、お客様に表示し続けない。
 * `next` は一緒に送られてきた翻訳（無ければ `before` のまま）。更新済みの自動翻訳は残す。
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
type SoldOutColumns = { isAvailable: boolean; lunchSoldOutOn: string | null; dinnerSoldOutOn: string | null };
/**
 * 売り切れの状態。soldOutSlots は、提供する時間帯のうち本日売り切れのもの。
 * すべての時間帯が売り切れの場合だけ stock を today とする（昼だけ売り切れの料理は、夜に提供するため available）
 */
export function stockOf(
	item: SoldOutColumns & { servingSlots: readonly ServingSlot[] },
	/** 店舗のいまの営業日 */
	serviceDate: string,
): { stock: StockState; soldOutSlots: ServingSlot[] } {
	const slots = servedSlots(item.servingSlots);
	const soldOutSlots = slots.filter((slot) => {
		const soldOutOn = slot === "lunch" ? item.lunchSoldOutOn : item.dinnerSoldOutOn;
		return soldOutOn !== null && soldOutOn >= serviceDate;
	});
	const stock = !item.isAvailable ? "until_back" : soldOutSlots.length === slots.length ? "today" : "available";
	return { stock, soldOutSlots };
}
/** undefined の列は変更しない */
type StockChange = Pick<SoldOutColumns, "isAvailable"> & Partial<SoldOutColumns>;
/**
 * 売り切れの操作で変更する列。
 * slot を指定した操作は、その時間帯だけを変える（昼と夜を別の担当者が操作しても、先の操作を取り消さないように）
 */
export const stockColumns = (state: StockState, serviceDate: string, slot: ServingSlot | null = null): StockChange => {
	const soldOutOn = state === "today" ? serviceDate : null;
	return {
		isAvailable: state !== "until_back",
		lunchSoldOutOn: slot === "dinner" ? undefined : soldOutOn,
		dinnerSoldOutOn: slot === "lunch" ? undefined : soldOutOn,
	};
};

// ---- 価格 ----

export type PriceChannel = "store" | "takeout" | "delivery";
/** 率は bp（10% = 1000） */
export type TaxToday = Readonly<Record<TaxCategory, number>>;
export const taxCategoryOf = (channel: PriceChannel, isAlcohol: boolean): TaxCategory =>
	channel === "store" || isAlcohol ? "standard" : "food";

/** 店内の価格。lunchPriceAmount の null は «昼も夜と同じ» */
export type StorePrices = { priceAmount: number | null; lunchPriceAmount: number | null };
/** その時間帯の店内の価格。画面・API・表の出力は、すべてこの処理で昼と夜の価格を決める */
export const priceAt = ({ priceAmount, lunchPriceAmount }: StorePrices, slot: ServingSlot): number | null =>
	slot === "lunch" ? (lunchPriceAmount ?? priceAmount) : priceAmount;
/** 昼と夜の価格から、保存する値を作る。夜と同じ昼の価格は保存しない（夜の価格を変えたときに、昼だけが残らないように） */
export const toStorePrices = (lunch: number | null, dinner: number | null): StorePrices => ({
	priceAmount: dinner,
	lunchPriceAmount: lunch === dinner ? null : lunch,
});

/** お客様に表示する税込の価格 */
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
/** 店内の価格の一括変更。昼の価格を別に登録している料理は、昼と夜の両方に適用する */
export const changeStorePrices = (item: StorePrices, change: PriceChange, roundTo = 1): StorePrices =>
	item.lunchPriceAmount === null
		? { priceAmount: changePrice(item.priceAmount, change, roundTo), lunchPriceAmount: null }
		: toStorePrices(
				changePrice(item.lunchPriceAmount, change, roundTo),
				changePrice(item.priceAmount, change, roundTo),
			);

// ---- 料理 ----

export type MenuOption = {
	kind: "size" | "addition";
	name: string;
	/** 料理の価格との差 */
	priceDelta: number;
	/** この時間帯だけで選べる。null は昼と夜の両方 */
	servingSlot: ServingSlot | null;
};
/** 1 品に登録できる写真と動画の合計 */
export const MAX_MENU_MEDIA = 10;
/** 1 品に登録できる動画のファイルの数 */
export const MAX_MENU_VIDEOS = 1;
/** 写真の縦横比（幅 / 高さ）。一般向けアプリの投稿と同じ */
export const MENU_PHOTO_RATIO = 9 / 16;
/** 動画のファイルの条件。長さは一般向けアプリの投稿と同じ */
export const MENU_VIDEO = {
	maxDurationMs: 120_000,
	maxBytes: 500 * 1024 * 1024,
	contentTypes: ["video/mp4", "video/quicktime"],
} as const;
/** 動画の変換の状態。completed になるまで、一般向けの画面に表示しない */
export type VideoStatus = "processing" | "completed" | "failed";
/** 店舗が登録した写真・動画。id は一般向けアプリの投稿（dish_media）と同じで、投稿の画面をこの ID で開ける */
export type MenuMedia = {
	id: string;
	kind: "photo" | "video";
	/** 一覧用 */
	thumbnailUrl: string;
	/** 画面全体に表示する画像。動画は表紙の画像 */
	imageUrl: string;
	/** 動画だけ */
	video: { status: VideoStatus; durationMs: number | null } | null;
};
/** 店舗向けの画面が持つ 1 品。DB の 1 行と 1 対 1 */
export type MenuItem = {
	id: string;
	sectionId: string | null;
	name: string;
	description: string | null;
	/** 店内の価格。昼の価格を別に登録した料理では、夜の価格 */
	priceAmount: number | null;
	/** 店内の昼の価格。null は priceAmount と同じ */
	lunchPriceAmount: number | null;
	takeoutPriceAmount: number | null;
	deliveryPriceAmount: number | null;
	priceCurrency: string;
	priceIncludesTax: boolean;
	isAlcohol: boolean;
	/** «時価» «1 本» «2 名様から» */
	priceNote: string | null;
	/** 写真と動画。表示順で、先頭が一覧に表示する表紙 */
	media: readonly MenuMedia[];
	allergenStatus: AllergenStatus;
	allergens: readonly string[];
	mayContain: readonly string[];
	allergenCheckedMs: number | null;
	labels: readonly MenuLabel[];
	isSignature: boolean;
	stock: StockState;
	/** 提供する時間帯のうち、本日売り切れのもの */
	soldOutSlots: readonly ServingSlot[];
	isPublished: boolean;
	/** 掲載期間（営業日）。null は指定なし */
	listedFrom: string | null;
	listedUntil: string | null;
	servingSlots: readonly ServingSlot[];
	/** 提供の時間帯を時刻で指定する場合だけ入る。営業日の 0 時からの分で、翌 1 時は 1500 */
	serveFromMinute: number | null;
	serveUntilMinute: number | null;
	translations: Translations;
	/** 料理の種類。店舗提案での検索と、投稿との関連付けの条件に使う。公開に必須 */
	dishCategory: { id: string; name: string } | null;
	options: readonly MenuOption[];
	sortOrder: number;
	lockNo: number;
};
export type MenuSection = { id: string; name: string; translations: Translations; sortOrder: number };

export const localized = (
	base: { name: string; description?: string | null; translations: Translations },
	language: string,
): { name: string; description: string | null } => {
	const translated = base.translations[language as MenuLanguage];
	return {
		name: translated?.name || base.name,
		description: translated?.description || (base.description ?? null),
	};
};

/** 表示順に見出しへ分ける。見出しの無い料理が先頭に来る */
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

// ---- 文章の貼り付け ----

export type PastedLine = { kind: "section"; name: string } | { kind: "item"; name: string; price: number | null };
const HEADING = /^(?:[【［[〔■●◆▼#＃]+)\s*(.+?)\s*[】］\]〕]*$/;
const DIGITS = "([0-9０-９][0-9０-９,，]*)";
const TAX_NOTE = "\\s*(?:[(（]?税[込抜別][)）]?)?$";
/** 価格の前に区切りか ¥ があるか、後ろに 円 があるものだけ。«モルツ2» を 2 円にしない */
const PRICES = [
	new RegExp(`^(.*?)(?:[\\s　:：…・.、]+[¥￥\\\\]?|[¥￥\\\\])\\s*${DIGITS}\\s*円?${TAX_NOTE}`),
	new RegExp(`^(.*?)${DIGITS}\\s*円${TAX_NOTE}`),
];
const toDigits = (text: string) =>
	text.replace(/[０-９]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0)).replace(/[,，]/g, "");
/**
 * «唐揚げ 680» «【焼き物】» のような行の並びを、見出しと料理にする。
 * 価格の無い行は、価格なしの料理として返す（取り除くと、登録されていないことに気づけない）。
 */
export function parsePastedMenu(text: string): PastedLine[] {
	return text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line): PastedLine => {
			const heading = HEADING.exec(line);
			if (heading) return { kind: "section", name: cutText(heading[1], 100) };
			const priced = PRICES[0].exec(line) ?? PRICES[1].exec(line);
			const name = priced?.[1].trim();
			// 名前が残らない行（数字だけ）は、価格ではなく名前として扱う
			if (!priced || !name) return { kind: "item", name: cutText(line, 100), price: null };
			const price = Number(toDigits(priced[2]));
			return Number.isSafeInteger(price) && price < 10_000_000
				? { kind: "item", name: cutText(name, 100), price }
				: { kind: "item", name: cutText(line, 100), price: null };
		});
}
