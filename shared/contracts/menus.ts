/**
 * #2197 メニュー（店向け）と、店のページに出す読み取り（一般向け）の入出力。
 *
 * 【設計】
 * - 品の直しは 1 件でも 200 件でも `PATCH menu-items` の 1 つ。まとめて直す・元に戻す・取り込みの直しが同じ道を通る。
 * - 売り切れだけは別の口（`menu-items/stock`）。スタッフの権限で押せて、品の版（lockNo）を進めない
 *   （店長が値段を直している間に売り切れを押しても、店長の保存が «ほかの人が先に直した» にならない）。
 * - メニューの丸ごとを 1 回で返す。品 200 の店でも、開いた後の並べ替え・検索・まとめ直しに通信を待たせない。
 */
import { z } from "zod";
import { ALLERGEN_WORDS } from "../domain/import/allergens";
import {
	ALLERGEN_STATUSES,
	MENU_KINDS,
	MENU_LABELS,
	MAX_MENU_PHOTOS,
	MENU_LANGUAGES,
	STOCK_STATES,
	type MenuItem,
	type MenuKind,
	type MenuSection,
	type MenuStatus,
	type PublicMenu,
	type StockState,
	type TaxToday,
	type Translations,
} from "../domain/menu";
import type { StoreImage } from "../domain/storeImage";
import type { PhotoKind } from "./storeMedia";
import { dateSchema, idSchema, instantMsSchema, optionalTextSchema, textSchema } from "./common";

/** 1 回で送れる品の数。まとめ直し・貼り付け・取り込みに共通 */
export const MAX_ITEMS_PER_REQUEST = 500;
/** 1 店のメニューの数（消したものを除く） */
export const MAX_MENUS = 50;

const allergenCodes = ALLERGEN_WORDS.map((word) => word.code) as [string, ...string[]];
const lockNoSchema = z.number().int().min(0);
/** 1,000 万円まで。桁を間違えた値を止める */
const amountSchema = z.number().int().min(0).max(9_999_999).nullable();
const minuteSchema = z.number().int().min(0).max(2160).nullable();
const isUnique = (values: readonly unknown[]) => new Set(values).size === values.length;

export const translationsSchema = z
	.object(
		Object.fromEntries(
			MENU_LANGUAGES.map((language) => [
				language,
				z
					.object({
						name: z.string().trim().max(200).optional(),
						description: z.string().trim().max(2000).optional(),
						isDraft: z.boolean().optional(),
					})
					.strict()
					.optional(),
			]),
		),
	)
	.strict()
	// 空の欄は持たない。«英語なし» を «英語が空» と区別しない
	.transform((value) => {
		const kept: Translations = {};
		for (const language of MENU_LANGUAGES) {
			const { name, description, isDraft } = (value as Translations)[language] ?? {};
			if (name || description)
				kept[language] = {
					...(name ? { name } : {}),
					...(description ? { description } : {}),
					...(isDraft ? { isDraft } : {}),
				};
		}
		return kept;
	});

// ==== メニュー ====

export type MenuSummary = {
	id: string;
	kind: MenuKind;
	name: string;
	description: string | null;
	translations: Translations;
	status: MenuStatus;
	/** 公開の予約の時刻 */
	publishAtMs: number | null;
	/** 最後に公開した時刻。一度も出していなければ null */
	lastPublishedMs: number | null;
	validFrom: string | null;
	validUntil: string | null;
	itemCount: number;
	soldOutCount: number;
	/** 値段も «時価» などの言葉も無い品 */
	unpricedCount: number;
	/** アレルギーをまだ確かめていない品 */
	allergenUncheckedCount: number;
	/** 料理カテゴリーが未設定の、表示する品目。1 件でもあると公開できない */
	uncategorizedCount: number;
	updatedMs: number;
	lockNo: number;
};
/** `GET menus` */
export type MenuList = {
	menus: readonly MenuSummary[];
	/** 店舗認証が済んでいて、公開できるか */
	canPublish: boolean;
	/** 店のページとまだ結び付いていない店（練習用・申請中）。メニューを作れない */
	isLinked: boolean;
};
/** `GET menus/:menuId`。並びは区分・品とも出す順 */
export type MenuDetail = {
	menu: MenuSummary;
	sections: readonly MenuSection[];
	items: readonly MenuItem[];
	/** きょうの税率。«お客さんの見え方» を画面で作るのに使う */
	tax: TaxToday;
	/** 店のいまの営業日 */
	serviceDate: string;
	canPublish: boolean;
	/** 同じ種類で、いま出ているメニュー（公開すると下がる） */
	replaces: { id: string; name: string } | null;
};

const menuFields = {
	name: textSchema(100),
	kind: z.enum(MENU_KINDS),
	description: optionalTextSchema(1000),
	validFrom: dateSchema.nullable(),
	validUntil: dateSchema.nullable(),
	translations: translationsSchema,
};
export const createMenuInput = z.object({
	/** 画面が決める。送り直しても 2 つできない */
	id: idSchema,
	name: menuFields.name,
	kind: menuFields.kind,
	/** 最初から作っておく区分 */
	sections: z.array(textSchema(100)).max(50).default([]),
});
export type CreateMenuInput = z.input<typeof createMenuInput>;
/** `POST menus/:menuId/copy`。出しているメニューを «下書きで直す» ときと、写して作るとき */
export const copyMenuInput = z.object({ id: idSchema, name: menuFields.name.optional() });
export const updateMenuInput = z.object(menuFields).partial().extend({ lockNo: lockNoSchema });
export type UpdateMenuInput = z.input<typeof updateMenuInput>;
/** `POST menus/:menuId/publish`。publishAtMs を付けると、その時刻に公開する */
export const publishMenuInput = z.object({ publishAtMs: instantMsSchema.nullish() });
export type PublishMenuResult = {
	menu: MenuSummary;
	/** 代わりに下がったメニュー */
	replaced: readonly { id: string; name: string }[];
};
export const deletedInput = z.object({ isDeleted: z.boolean() });
export const orderInput = z.object({ ids: z.array(idSchema).min(1).max(200).refine(isUnique, "duplicated") });

// ==== 区分 ====

export const createSectionInput = z.object({ id: idSchema, name: textSchema(100) });
export const updateSectionInput = z.object({ name: textSchema(100), translations: translationsSchema }).partial();
/** `PUT menus/:menuId/layout`。並べ替えと、品を別の区分へ動かす操作。送ったものの並びだけが変わる */
export const layoutInput = z.object({
	sectionIds: z.array(idSchema).max(200).refine(isUnique, "duplicated").optional(),
	groups: z
		.array(z.object({ sectionId: idSchema.nullable(), itemIds: z.array(idSchema).max(1000) }))
		.max(201)
		.refine((groups) => isUnique(groups.flatMap((group) => group.itemIds)), "duplicated")
		.optional(),
});
export type LayoutInput = z.input<typeof layoutInput>;

// ==== 品 ====

const optionSchema = z.object({
	kind: z.enum(["size", "addition"]),
	name: textSchema(50),
	priceDelta: z.number().int().min(-9_999_999).max(9_999_999),
});
/** 登録済みの写真か、`POST media/menu-photos` が返した uploadPath */
const menuPhotoSchema = z.union([
	z.object({ id: idSchema }).strict(),
	z.object({ uploadPath: z.string().max(300) }).strict(),
]);
export type MenuPhotoInput = z.output<typeof menuPhotoSchema>;
const isUniquePhoto = (photos: readonly MenuPhotoInput[]) =>
	isUnique(photos.map((photo) => ("id" in photo ? photo.id : photo.uploadPath)));
const itemFields = z.object({
	sectionId: idSchema.nullable(),
	name: textSchema(100),
	description: optionalTextSchema(1000),
	priceAmount: amountSchema,
	takeoutPriceAmount: amountSchema,
	deliveryPriceAmount: amountSchema,
	priceIncludesTax: z.boolean(),
	isAlcohol: z.boolean(),
	priceNote: optionalTextSchema(50),
	/** 表示順に並べた全部。送らなかった写真は外れる */
	photos: z.array(menuPhotoSchema).max(MAX_MENU_PHOTOS).refine(isUniquePhoto, "duplicated"),
	allergenStatus: z.enum(ALLERGEN_STATUSES),
	allergens: z.array(z.enum(allergenCodes)).max(50),
	mayContain: z.array(z.enum(allergenCodes)).max(50),
	labels: z.array(z.enum(MENU_LABELS)).max(MENU_LABELS.length),
	isSignature: z.boolean(),
	isHidden: z.boolean(),
	serveFromMinute: minuteSchema,
	serveUntilMinute: minuteSchema,
	translations: translationsSchema,
	dishCategoryId: z.string().max(40).nullable(),
	options: z.array(optionSchema).max(30),
});
type ItemFields = Partial<z.output<typeof itemFields>>;
/** 一緒に送らないと意味が決まらない項目を、片方だけ送らせない */
function checkTogether(item: ItemFields, ctx: z.RefinementCtx): void {
	const { allergenStatus, allergens, mayContain, serveFromMinute: from, serveUntilMinute: until } = item;
	const allergenFields = [allergenStatus, allergens, mayContain].filter((value) => value !== undefined).length;
	const listed = (allergens?.length ?? 0) + (mayContain?.length ?? 0) > 0;
	if (
		(allergenFields !== 0 && allergenFields !== 3) ||
		(allergenFields === 3 && (allergenStatus === "listed") !== listed)
	) {
		ctx.addIssue({ code: "custom", path: ["allergenStatus"], message: "allergen_mismatch" });
	}
	if ((from === undefined) !== (until === undefined) || ((from ?? null) === null) !== ((until ?? null) === null)) {
		ctx.addIssue({ code: "custom", path: ["serveUntilMinute"], message: "serve_time_incomplete" });
	} else if (typeof from === "number" && typeof until === "number" && from >= until) {
		ctx.addIssue({ code: "custom", path: ["serveUntilMinute"], message: "serve_time_order" });
	}
}

/** `POST menus/:menuId/items` */
export const createItemsInput = z.object({
	items: z
		.array(itemFields.partial().required({ name: true }).extend({ id: idSchema }).superRefine(checkTogether))
		.min(1)
		.max(MAX_ITEMS_PER_REQUEST),
});
export type CreateItemsInput = z.input<typeof createItemsInput>;
export type NewMenuItem = CreateItemsInput["items"][number];
const itemChangeSchema = itemFields.partial().extend({ isDeleted: z.boolean().optional() }).superRefine(checkTogether);
/** `PATCH menu-items`。lockNo を付けた品がほかの人に直されていたら、1 件も直さず EDITED_BY_OTHERS */
export const updateItemsInput = z.object({
	items: z
		.array(z.object({ id: idSchema, lockNo: lockNoSchema.optional(), set: itemChangeSchema }))
		.min(1)
		.max(MAX_ITEMS_PER_REQUEST)
		.refine((items) => isUnique(items.map((item) => item.id)), "duplicated"),
});
export type UpdateItemsInput = z.input<typeof updateItemsInput>;
export type MenuItemChange = z.input<typeof itemChangeSchema>;
/** `POST menu-items/stock` */
export const stockInput = z.object({
	itemIds: z.array(idSchema).min(1).max(MAX_ITEMS_PER_REQUEST),
	state: z.enum(STOCK_STATES),
});
export type StockInput = { itemIds: readonly string[]; state: StockState };
/** 直した後の品。消した品は items に入らない */
export type ItemsResult = { items: readonly MenuItem[] };
export type DeletedItem = { id: string; name: string; deletedMs: number };

/** `GET dish-categories?q=`。料理カテゴリーを選ぶ。候補は一般向けの投稿画面と同じ検索が返す */
export const dishCategoryInput = z.object({ q: textSchema(100) });
/** `GET dish-categories/suggestion?name=`。品目名から推定した 1 件。推定できなければ空 */
export const dishCategorySuggestionInput = z.object({ name: textSchema(100) });
export type DishCategoryChoice = { id: string; name: string };

// ==== 一般向け（鍵の要らない人も読む） ====

/** `GET /v1/restaurants/:id/{menus,photos,videos,news}` に共通。無い言葉は日本語で返す */
export const publicLanguageInput = z.object({ lang: z.string().max(20).optional() });
/** 店がまだ何も出していないときは空。404 は «その店が無い» だけ */
export type PublicMenus = {
	menus: readonly PublicMenu[];
	/** 店が最後に直した時刻 */
	updatedMs: number | null;
};
export type PublicPhoto = {
	id: string;
	kind: PhotoKind;
	image: StoreImage;
	width: number | null;
	height: number | null;
	caption: string | null;
};
export type PublicPhotos = {
	/** 代表の 1 枚 */
	cover: PublicPhoto | null;
	/** 代表の 1 枚と同じ画像は入らない */
	photos: readonly PublicPhoto[];
};
export type PublicNews = {
	id: string;
	title: string;
	body: string | null;
	image: StoreImage | null;
	startsMs: number;
	endsMs: number;
	/** 予約ページにも出すか */
	showsOnBooking: boolean;
};
/** 投稿の中身（動画・料理・投稿者）は、いまの投稿の口から id で読む */
export type PublicVideo = {
	dishMediaId: string;
	isPinned: boolean;
	/** 店の公式アカウントの投稿か。客の投稿を店が選んで並べたものは false */
	isOfficial: boolean;
	/** 関連付けた品（公開中のメニューにあるもの） */
	menuItemIds: readonly string[];
};
/** `GET /v1/restaurants/:id/replies`。投稿・口コミへの店舗の返信。店舗名を付けて、対象の下に表示する */
export type PublicReply = {
	target: { type: "dish_media" | "dish_reviews"; id: string };
	storeName: string;
	body: string;
	repliedMs: number;
};
