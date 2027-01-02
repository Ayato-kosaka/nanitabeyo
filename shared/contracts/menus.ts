/**
 * #2197 / #2246 店舗が登録する料理（店舗向け）と、お知らせ・写真などの一般向けの入出力。
 *
 * 【設計】
 * - 登録の単位は «料理» だけ。見出しは表示の区切りで、公開の状態を持たない。一般向けの «この店の料理» は dishes.ts。
 * - 料理の変更は 1 件でも 200 件でも `PATCH menu-items` の 1 つ。一括の公開・非公開・掲載期間・価格の変更、
 *   直後の取り消し、取り込みの修正は、すべて同じ処理を通る。1 件でも失敗すれば、全件を変更しない。
 * - 売り切れだけは別のエンドポイント（`menu-items/stock`）とする。スタッフの権限で操作でき、料理の版（lockNo）を
 *   進めない（店長が価格を編集している間に売り切れを設定しても、店長の保存を拒否しない）。
 * - 料理の全件を 1 回で返す。料理が 200 品の店舗でも、並べ替え・検索・一括変更のたびに通信を待たせない。
 */
import { z } from "zod";
import { ALLERGEN_WORDS } from "../domain/import/allergens";
import {
	ALLERGEN_STATUSES,
	MENU_LABELS,
	MAX_MENU_MEDIA,
	MAX_MENU_VIDEOS,
	MENU_LANGUAGES,
	SERVING_SLOTS,
	STOCK_STATES,
	type MenuItem,
	type MenuSection,
	type ServingSlot,
	type StockState,
	type TaxToday,
	type Translations,
} from "../domain/menu";
import type { StoreImage } from "../domain/storeImage";
import { isStorableText } from "../domain/storableText";
import type { PhotoKind } from "./storeMedia";
import { dateSchema, idSchema, optionalTextSchema, pageInput, type Page, textSchema } from "./common";
import type { GuestPost } from "./storeVideos";

/** 1 回で送れる料理の数。一括変更・貼り付け・取り込みに共通 */
export const MAX_ITEMS_PER_REQUEST = 500;
/** 1 店舗の料理と見出しの数（削除したものを除く） */
export const MAX_MENU_ITEMS = 1000;
export const MAX_MENU_SECTIONS = 200;

const allergenCodes = ALLERGEN_WORDS.map((word) => word.code) as [string, ...string[]];
const lockNoSchema = z.number().int().min(0);
/** 1,000 万円まで。桁を誤った値を拒否する */
const amountSchema = z.number().int().min(0).max(9_999_999).nullable();
const minuteSchema = z.number().int().min(0).max(2160).nullable();
const isUnique = (values: readonly unknown[]) => new Set(values).size === values.length;
/** 並べ替え。表示する順の ID */
export const orderInput = z.object({ ids: z.array(idSchema).min(1).max(200).refine(isUnique, "duplicated") });

export const translationsSchema = z
	.object(
		Object.fromEntries(
			MENU_LANGUAGES.map((language) => [
				language,
				z
					.object({
						name: z.string().trim().max(200).refine(isStorableText, "not_storable").optional(),
						description: z.string().trim().max(2000).refine(isStorableText, "not_storable").optional(),
						isDraft: z.boolean().optional(),
					})
					.strict()
					.optional(),
			]),
		),
	)
	.strict()
	// 空の欄は保存しない。«英語なし» と «英語が空» を区別しない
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

// ==== 料理の一覧 ====

/** `GET menu-items`。見出し・料理とも表示する順 */
export type MenuCatalog = {
	sections: readonly MenuSection[];
	items: readonly MenuItem[];
	/** 今日の税率。«お客様への表示» を画面で作るのに使う */
	tax: TaxToday;
	/** 店舗のいまの営業日 */
	serviceDate: string;
	/** 店舗がメニュー全体の提供を停止している時間帯（`PUT page/slots/visibility`）。この時間帯だけの料理は、お客様に表示しない */
	pausedSlots: readonly ServingSlot[];
	/** 店舗認証が完了しているか。完了までは、公開中の料理もお客様に表示しない */
	canPublish: boolean;
	/** 店舗のページと結び付いていない店舗（練習用・申請中）では、料理を登録できない */
	isLinked: boolean;
};

// ==== 見出し ====

/** `POST menu-sections`。id は画面が決める。再送しても 2 件にならない。同じ名前は登録できない（SECTION_NAME_TAKEN） */
export const createSectionInput = z.object({ id: idSchema, name: textSchema(100) });
/** `PATCH menu-sections/:sectionId` */
export const updateSectionInput = z.object({ name: textSchema(100), translations: translationsSchema }).partial();
/** `PUT menu-items/layout`。並べ替えと、料理を別の見出しへ移す操作。送ったものの並びだけが変わる */
export const layoutInput = z.object({
	sectionIds: z.array(idSchema).max(MAX_MENU_SECTIONS).refine(isUnique, "duplicated").optional(),
	groups: z
		.array(z.object({ sectionId: idSchema.nullable(), itemIds: z.array(idSchema).max(MAX_MENU_ITEMS) }))
		.max(MAX_MENU_SECTIONS + 1)
		.refine((groups) => isUnique(groups.flatMap((group) => group.itemIds)), "duplicated")
		.optional(),
});
export type LayoutInput = z.input<typeof layoutInput>;

// ==== 料理 ====

const optionSchema = z.object({
	kind: z.enum(["size", "addition"]),
	name: textSchema(50),
	priceDelta: z.number().int().min(-9_999_999).max(9_999_999),
	/** この時間帯だけで選べる。省略は昼と夜の両方 */
	servingSlot: z.enum(SERVING_SLOTS).nullable().default(null),
});
const uploadPathSchema = z.string().max(300);
/**
 * 登録済みの写真・動画（id）、`POST media/menu-photos` が返した写真（uploadPath）、
 * `POST media/menu-videos` で送信した動画（videoPath）と表紙の画像（uploadPath）のいずれか
 */
const menuMediaSchema = z.union([
	z.object({ id: idSchema }).strict(),
	z.object({ videoPath: uploadPathSchema, uploadPath: uploadPathSchema }).strict(),
	z.object({ uploadPath: uploadPathSchema }).strict(),
]);
export type MenuMediaInput = z.output<typeof menuMediaSchema>;
const isUniqueMedia = (media: readonly MenuMediaInput[]) =>
	isUnique(media.map((one) => ("id" in one ? one.id : "videoPath" in one ? one.videoPath : one.uploadPath)));
const itemFields = z.object({
	sectionId: idSchema.nullable(),
	name: textSchema(100),
	description: optionalTextSchema(1000),
	/** 店内の価格。昼の価格を別に登録する場合は、夜の価格 */
	priceAmount: amountSchema,
	/** 店内の昼の価格。null は priceAmount と同じ。priceAmount が無い料理には登録できない */
	lunchPriceAmount: amountSchema,
	takeoutPriceAmount: amountSchema,
	deliveryPriceAmount: amountSchema,
	priceIncludesTax: z.boolean(),
	isAlcohol: z.boolean(),
	priceNote: optionalTextSchema(50),
	/** 写真と動画の全件を、表示する順に並べる。送らなかったものは外れる */
	media: z
		.array(menuMediaSchema)
		.max(MAX_MENU_MEDIA)
		.refine(isUniqueMedia, "duplicated")
		.refine((media) => media.filter((one) => "videoPath" in one).length <= MAX_MENU_VIDEOS, "too_many_videos"),
	allergenStatus: z.enum(ALLERGEN_STATUSES),
	allergens: z.array(z.enum(allergenCodes)).max(50),
	mayContain: z.array(z.enum(allergenCodes)).max(50),
	labels: z.array(z.enum(MENU_LABELS)).max(MENU_LABELS.length),
	isSignature: z.boolean(),
	/** 公開には料理の種類が必要（MENU_NEEDS_CATEGORY） */
	isPublished: z.boolean(),
	/** 掲載期間（営業日）。null は指定なし */
	listedFrom: dateSchema.nullable(),
	listedUntil: dateSchema.nullable(),
	/** 空は終日 */
	servingSlots: z.array(z.enum(SERVING_SLOTS)).max(SERVING_SLOTS.length).refine(isUnique, "duplicated"),
	serveFromMinute: minuteSchema,
	serveUntilMinute: minuteSchema,
	translations: translationsSchema,
	dishCategoryId: z.string().max(40).refine(isStorableText, "not_storable").nullable(),
	options: z.array(optionSchema).max(30),
});
type ItemFields = Partial<z.output<typeof itemFields>>;
/** 一緒に送らないと意味が決まらない項目を、片方だけ送らせない */
function checkTogether(item: ItemFields, ctx: z.RefinementCtx): void {
	const { allergenStatus, allergens, mayContain, serveFromMinute: from, serveUntilMinute: until } = item;
	// 片方だけの変更は、保存済みの価格と合わせてサーバーが確かめる
	if (item.priceAmount === null && typeof item.lunchPriceAmount === "number")
		ctx.addIssue({ code: "custom", path: ["lunchPriceAmount"], message: "lunch_price_alone" });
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
	// 片方だけの変更は、保存済みの日付との前後をサーバーが確かめる
	if (item.listedFrom && item.listedUntil && item.listedFrom > item.listedUntil)
		ctx.addIssue({ code: "custom", path: ["listedUntil"], message: "date_order" });
}

/** `POST menu-items` */
export const createItemsInput = z.object({
	items: z
		.array(itemFields.partial().required({ name: true }).extend({ id: idSchema }).superRefine(checkTogether))
		.min(1)
		.max(MAX_ITEMS_PER_REQUEST),
});
export type CreateItemsInput = z.input<typeof createItemsInput>;
export type NewMenuItem = CreateItemsInput["items"][number];
/**
 * isDeleted: true にすると非公開になる。元に戻しても、公開は改めて行う。
 * 削除した料理に送れるのは、isDeleted: false を含む変更だけ（ほかの項目も一緒に変更できる）。それ以外は NOT_FOUND。
 * isDeleted: true だけの送信し直しは、何も変更せずに成功とする
 */
const itemChangeSchema = itemFields.partial().extend({ isDeleted: z.boolean().optional() }).superRefine(checkTogether);
/** `PATCH menu-items`。lockNo を付けた料理がほかの担当者に変更されていた場合は、1 件も変更せず EDITED_BY_OTHERS */
export const updateItemsInput = z.object({
	items: z
		.array(z.object({ id: idSchema, lockNo: lockNoSchema.optional(), set: itemChangeSchema }))
		.min(1)
		.max(MAX_ITEMS_PER_REQUEST)
		.refine((items) => isUnique(items.map((item) => item.id)), "duplicated"),
});
export type UpdateItemsInput = z.input<typeof updateItemsInput>;
export type MenuItemChange = z.input<typeof itemChangeSchema>;
/**
 * `POST menu-items/copy`。複製は非公開で、元の料理の直後に入る。写真・動画と、店舗が関連付けた投稿を引き継ぐ。
 * 投稿者が選択した関連付けは引き継がない（投稿者が選択できる料理は、投稿 1 件に 1 つのため）
 */
export const copyItemsInput = z.object({
	items: z
		.array(z.object({ sourceId: idSchema, id: idSchema }))
		.min(1)
		.max(MAX_ITEMS_PER_REQUEST)
		.refine((items) => isUnique(items.map((item) => item.id)), "duplicated"),
});
export type CopyItemsInput = z.input<typeof copyItemsInput>;
/** `POST menu-items/stock` */
export const stockInput = z
	.object({
		itemIds: z.array(idSchema).min(1).max(MAX_ITEMS_PER_REQUEST),
		state: z.enum(STOCK_STATES),
		/**
		 * 変更する時間帯。省略は昼と夜の両方。指定した場合、もう一方の時間帯の «本日売り切れ» は変えない。
		 * «解除するまで» 売り切れの料理は、時間帯ごとの状態を持たない。時間帯を指定しても、もう一方の時間帯も解除する
		 */
		slot: z.enum(SERVING_SLOTS).nullable().optional(),
	})
	.refine((input) => !input.slot || input.state !== "until_back", { path: ["slot"], message: "slot_until_back" });
export type StockInput = { itemIds: readonly string[]; state: StockState; slot?: ServingSlot | null };
/** 変更後の料理。削除した料理は items に入らない */
export type ItemsResult = {
	items: readonly MenuItem[];
	/**
	 * 料理の種類を変更したときに、元の種類に残した SNS の投稿の件数。無ければ省略する。
	 * 移す先に、非表示になった同じ投稿がある場合に残る
	 */
	keptPostCount?: number;
	/** `POST menu-items` で、登録済みで、その後に変更または削除されていたため、送られた内容を反映しなかった料理。無ければ省略する */
	registeredIds?: readonly string[];
};
/** `GET menu-items/deleted`。30 日以内に削除した料理。`PATCH menu-items` の `isDeleted: false` で復元する */
export type DeletedItem = { id: string; name: string; deletedMs: number };

/** `GET dish-categories?q=`。料理の種類を選択する。候補は一般向けの投稿画面と同じ検索が返す */
export const dishCategoryInput = z.object({ q: textSchema(100) });
export type DishCategoryChoice = { id: string; name: string };
/**
 * `POST dish-categories/suggestions`。料理名から推定した候補。推定できない料理名は入らない。
 * 登録はせず、店舗が選択した種類を `PATCH menu-items` で保存する
 */
export const suggestCategoriesInput = z.object({ names: z.array(textSchema(100)).min(1).max(MAX_ITEMS_PER_REQUEST) });
export type CategorySuggestion = { name: string; category: DishCategoryChoice };

// ==== 投稿との関連付け ====

/** `GET menu-items/:itemId/posts`。候補は、料理の種類が同じ、この店舗の投稿 */
export const itemPostsInput = pageInput;
export type ItemPost = GuestPost & {
	/**
	 * 店舗が追加した投稿か（お客様には «店舗が追加» と表示する）。false はお客様の投稿。
	 * 店舗が追加した投稿は、どの料理からも外すとお客様に表示されなくなり、`PUT` では元に戻せない
	 */
	isAddedByStore: boolean;
};
export type LinkedPost = ItemPost & {
	/** author: 投稿者が選択 / store: 店舗が選択。取り消せるのは store だけ */
	linkedBy: "author" | "store";
	linkedMs: number;
};
export type ItemPosts = {
	linked: readonly LinkedPost[];
	/** 投稿者がほかの料理を選択した投稿は入らない */
	candidates: Page<ItemPost>;
};
/**
 * `GET menu-items/:itemId/posts/counts`。料理の種類を変更すると、変更前の種類に残るものと、新しい種類に移るものの件数。
 * 保存の前に表示する。料理の種類が未設定の料理では、すべて 0
 */
export type ItemPostCounts = {
	/** 残る。この料理に関連付いているお客様の投稿 */
	guestPosts: number;
	/** 残る。この料理の写真・動画・投稿に付いているお客様のレビュー */
	reviews: number;
	/** 移る。この料理に関連付いている、店舗が追加した投稿 */
	addedPosts: number;
};

// ==== 一般向け（認証の不要な画面も読み取る） ====

/** `GET /v1/restaurants/:id/{dishes,news}` に共通。登録の無い言語は日本語で返す */
export const publicLanguageInput = z.object({ lang: z.string().max(20).optional() });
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
/** 店舗が追加した SNS の投稿。投稿の内容（動画・料理・投稿者）は、`GET /v1/dish-media?ids=` で読む */
export type PublicVideo = {
	dishMediaId: string;
	/** 関連付けた料理（公開中のもの） */
	menuItemIds: readonly string[];
};
/** `GET /v1/restaurants/:id/replies`。口コミへの店舗の返信。店舗名を付けて、対象の下に表示する */
export type PublicReply = {
	target: { type: "dish_reviews"; id: string };
	storeName: string;
	body: string;
	repliedMs: number;
};
