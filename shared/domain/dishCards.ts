/**
 * #2246 一般向けの «この店の料理» の規則（正本）。1 枚の単位・表示名・価格・出所・表紙・並び順・絞り込みを決める。
 *
 * 【設計】
 * - 1 枚は «掲載中の料理» か、«料理に関連付いていない投稿を料理の種類ごとにまとめたもの» のどちらか。
 *   名称や種類の一致では関連付けない（誤った料理名と価格を表示しないため）。
 * - 種類ごとにまとめ、種類の順は «店舗提案で選択した種類 → いいねの合計 → 店舗の表示順» とする。
 *   店舗が追加した投稿であることや広告を、順位の理由にしない。
 * - 登録した料理には価格、登録していない種類には評価を付ける。1 枚に両方を付けない。
 * - 店舗の価格は、店舗が登録した写真・動画だけに付ける。投稿には、店舗が追加したものを含めて付けない
 *   （写っている料理が、店舗の登録した料理と同じとは限らないため）。
 * - 価格・売り切れ・サイズと追加は、店舗が提供を止めている時間帯（pausedSlots）を除いて決める。
 */
import {
	type AllergenStatus,
	guestPrice,
	groupItems,
	localized,
	type MenuItem,
	type MenuLabel,
	type MenuOption,
	type MenuSection,
	priceAt,
	servedSlots,
	type ServingSlot,
	type TaxToday,
} from "./menu";

// ---- 登録した料理 ----

export type GuestPrice = {
	/** 税込。昼と夜で異なる場合は夜の価格。null の場合は note（«時価» など）を表示し、それも無ければ店舗への確認を案内する */
	amount: number | null;
	/** 昼の価格。夜と異なる場合だけ入る。両方を並べて表示する */
	lunch: { amount: number; isFrom: boolean } | null;
	currency: string;
	/** サイズによって価格が異なる。amount は最も低い価格で、«〜» を付けて表示する */
	isFrom: boolean;
	note: string | null;
};
/** 登録した料理の、お客様への表示 */
export type GuestDish = {
	id: string;
	name: string;
	description: string | null;
	dishCategoryId: string;
	price: GuestPrice;
	/** 税込。扱っていない場合は null */
	takeoutPrice: number | null;
	deliveryPrice: number | null;
	servingSlots: readonly ServingSlot[];
	/** 時刻を指定した料理だけ。営業日の 0 時からの分 */
	serveFromMinute: number | null;
	serveUntilMinute: number | null;
	/** 掲載の終了日。期間限定の料理だけ */
	listedUntil: string | null;
	labels: readonly MenuLabel[];
	isSignature: boolean;
	/** 提供する時間帯のすべてが売り切れ */
	isSoldOut: boolean;
	/** 本日売り切れの時間帯。昼だけの売り切れでは isSoldOut は false */
	soldOutSlots: readonly ServingSlot[];
	isDrink: boolean;
	/** status が unchecked の場合は、店舗への確認を案内する。空の一覧を «使用していない» と読まない */
	allergens: {
		status: AllergenStatus;
		contains: readonly string[];
		mayContain: readonly string[];
		checkedMs: number | null;
	};
	/** 差額は税込 */
	options: readonly MenuOption[];
};

/** 飲み物の種類（食品の分類の «drink»）。`dish_categories.tags` に上位の分類が入っている */
export const DRINK_CATEGORY_ID = "Q40050";
export const isDrinkCategory = (category: { id: string; tags: readonly string[] }): boolean =>
	category.id === DRINK_CATEGORY_ID || category.tags.includes(DRINK_CATEGORY_ID);

export function toGuestDish(
	item: MenuItem & { dishCategory: NonNullable<MenuItem["dishCategory"]> },
	{
		tax,
		language = "ja",
		isDrink = false,
		pausedSlots = [],
	}: {
		tax: TaxToday;
		language?: string;
		isDrink?: boolean;
		/** 店舗が全体を止めている時間帯 */
		pausedSlots?: readonly ServingSlot[];
	},
): GuestDish {
	const served = servedSlots(item.servingSlots, pausedSlots);
	const soldOutSlots = item.soldOutSlots.filter((slot) => served.includes(slot));
	const options = item.options
		// 止めている時間帯だけで選べるものは、料理・価格と同じく表示しない
		.filter(({ servingSlot }) => servingSlot === null || !pausedSlots.includes(servingSlot))
		.map((option) => ({
			...option,
			// サイズ・追加の差額も、料理の価格と同じ税の扱いで表示する
			priceDelta:
				Math.sign(option.priceDelta) * (guestPrice(Math.abs(option.priceDelta), item, "store", tax) as number) || 0,
		}));
	const priceIn = (slot: ServingSlot): { amount: number | null; isFrom: boolean } => {
		const amount = guestPrice(priceAt(item, slot), item, "store", tax);
		if (amount === null) return { amount, isFrom: false };
		const sizes = options
			.filter((option) => option.kind === "size" && (option.servingSlot === null || option.servingSlot === slot))
			.map((option) => option.priceDelta);
		// 差額が 0 円未満のサイズがあれば、その価格が最も低い
		return { amount: Math.max(0, amount + Math.min(0, ...sizes)), isFrom: sizes.some((delta) => delta !== 0) };
	};
	const [lunch, dinner] = [priceIn("lunch"), priceIn("dinner")];
	const isLunchOnly = served.length === 1 && served[0] === "lunch";
	const isSamePrice = lunch.amount === dinner.amount && lunch.isFrom === dinner.isFrom;
	return {
		id: item.id,
		...localized(item, language),
		dishCategoryId: item.dishCategory.id,
		price: {
			...(isLunchOnly ? lunch : dinner),
			lunch:
				served.length === 2 && !isSamePrice && lunch.amount !== null
					? { amount: lunch.amount, isFrom: lunch.isFrom }
					: null,
			currency: item.priceCurrency,
			note: item.priceNote,
		},
		takeoutPrice: guestPrice(item.takeoutPriceAmount, item, "takeout", tax),
		deliveryPrice: guestPrice(item.deliveryPriceAmount, item, "delivery", tax),
		servingSlots: pausedSlots.length > 0 ? served : item.servingSlots,
		serveFromMinute: item.serveFromMinute,
		serveUntilMinute: item.serveUntilMinute,
		listedUntil: item.listedUntil,
		labels: item.labels,
		isSignature: item.isSignature,
		isSoldOut: item.stock !== "available" || served.every((slot) => soldOutSlots.includes(slot)),
		soldOutSlots,
		isDrink: isDrink || item.isAlcohol,
		allergens: {
			status: item.allergenStatus,
			contains: item.allergens,
			mayContain: item.mayContain,
			checkedMs: item.allergenCheckedMs,
		},
		options,
	};
}

// ---- 素材 ----

/**
 * 素材の出所。
 * store: 店舗が登録した写真・動画 / added: 店舗が追加した SNS の投稿（«店舗が追加» と表示する。投稿した人が
 * 店舗であるとは限らないため、«公式» とは表示しない） / guest: そのほかの投稿
 */
export const MEDIA_ORIGINS = ["store", "added", "guest"] as const;
export type MediaOrigin = (typeof MEDIA_ORIGINS)[number];

/** 一般向けに表示できる素材 1 点。いいねが同数の場合の順に並べて渡す */
export type CardMedia = {
	id: string;
	/** 店舗 × 料理の種類（`dishes`） */
	dishId: string;
	dishCategoryId: string;
	origin: MediaOrigin;
	isVideo: boolean;
	likeCount: number;
	/** 関連付いた掲載中の料理と、店舗が決めた表示順。無ければ空 */
	links: readonly { menuItemId: string; sortOrder: number }[];
};

const byLikes = (a: CardMedia, b: CardMedia) => b.likeCount - a.likeCount;
/** 料理 1 品の素材。店舗の写真・動画（店舗の表示順）→ 関連付いた投稿（いいねの多い順。店舗が追加した投稿を優先しない） */
function mediaOfItem(menuItemId: string, media: readonly CardMedia[]): CardMedia[] {
	const linked = media.filter((one) => one.links.some((link) => link.menuItemId === menuItemId));
	const orderOf = (one: CardMedia) => one.links.find((link) => link.menuItemId === menuItemId)?.sortOrder ?? 0;
	return [
		...linked.filter((one) => one.origin === "store").sort((a, b) => orderOf(a) - orderOf(b)),
		...linked.filter((one) => one.origin !== "store").sort(byLikes),
	];
}

/** 素材を再生している間の表示。店舗の価格は、店舗が登録した写真・動画だけに付ける */
export const captionOf = (
	media: Pick<CardMedia, "origin">,
	dish: Pick<GuestDish, "name" | "price"> | null,
	categoryName: string,
): { name: string; price: GuestPrice | null } => ({
	name: dish?.name ?? categoryName,
	price: dish && media.origin === "store" ? dish.price : null,
});

// ---- 1 枚 ----

/** 素材の一覧の取得に使う ID。料理は `item-<料理の ID>`、種類ごとの投稿は `dish-<dishes の ID>` */
export const cardIdOf = {
	item: (menuItemId: string) => `item-${menuItemId}`,
	dish: (dishId: string) => `dish-${dishId}`,
};
export type DishCategory = { id: string; name: string; isDrink: boolean };
export type DishCard = {
	id: string;
	dishCategoryId: string;
	/** 料理名。登録していない場合は料理の種類名 */
	name: string;
	/** 登録した料理。関連付いていない投稿だけの 1 枚は null */
	dish: GuestDish | null;
	/** 再生する順。先頭が表紙 */
	media: readonly CardMedia[];
	servingSlots: readonly ServingSlot[];
	isDrink: boolean;
	isSoldOut: boolean;
	soldOutSlots: readonly ServingSlot[];
};

const totalOf = (media: Iterable<CardMedia>) => [...media].reduce((sum, one) => sum + one.likeCount, 0);

export function buildDishCards({
	dishes,
	media,
	categories,
	selectedCategoryId = null,
}: {
	/** 掲載中の料理。店舗の表示順 */
	dishes: readonly GuestDish[];
	media: readonly CardMedia[];
	categories: ReadonlyMap<string, DishCategory>;
	/** 店舗提案で選択した料理の種類 */
	selectedCategoryId?: string | null;
}): DishCard[] {
	const registered = dishes.flatMap((dish): DishCard[] => {
		const own = mediaOfItem(dish.id, media);
		if (own.length === 0) return [];
		return [
			{
				id: cardIdOf.item(dish.id),
				dishCategoryId: dish.dishCategoryId,
				name: dish.name,
				dish,
				media: own,
				servingSlots: dish.servingSlots,
				isDrink: dish.isDrink,
				isSoldOut: dish.isSoldOut,
				soldOutSlots: dish.soldOutSlots,
			},
		];
	});
	const listed = new Set(dishes.map((dish) => dish.id));
	const unlinked = new Map<string, CardMedia[]>();
	for (const one of media) {
		// 店舗の素材は、登録した料理の 1 枚にだけ含める
		if (one.origin === "store" || one.links.some((link) => listed.has(link.menuItemId))) continue;
		unlinked.set(one.dishId, [...(unlinked.get(one.dishId) ?? []), one]);
	}
	const posts = [...unlinked].map(([dishId, own]): DishCard => {
		const sorted = [...own].sort(byLikes);
		const { dishCategoryId } = sorted[0];
		const category = categories.get(dishCategoryId);
		return {
			id: cardIdOf.dish(dishId),
			dishCategoryId,
			name: category?.name ?? "",
			dish: null,
			media: sorted,
			servingSlots: [],
			isDrink: category?.isDrink ?? false,
			isSoldOut: false,
			soldOutSlots: [],
		};
	});

	// 種類の中は «店舗の表示順の料理 → 関連付いていない投稿の 1 枚»。sort は同順位の並びを変えない
	const cards = [...registered, ...posts];
	const likes = new Map<string, number>();
	for (const id of new Set(cards.map((card) => card.dishCategoryId)))
		likes.set(id, totalOf(new Set(cards.filter((card) => card.dishCategoryId === id).flatMap((card) => card.media))));
	const position = new Map<string, number>();
	cards.forEach((card, index) => {
		if (!position.has(card.dishCategoryId)) position.set(card.dishCategoryId, index);
	});
	const rank = (card: DishCard) => [
		// 売り切れは最後、飲み物はその前
		card.isSoldOut ? 2 : card.isDrink ? 1 : 0,
		card.dishCategoryId === selectedCategoryId ? 0 : 1,
		-(likes.get(card.dishCategoryId) as number),
		position.get(card.dishCategoryId) as number,
	];
	return cards.sort((a, b) => {
		const [left, right] = [rank(a), rank(b)];
		const at = left.findIndex((value, index) => value !== right[index]);
		return at < 0 ? 0 : left[at] - right[at];
	});
}

/** 写真も投稿も無い料理。見出しごとの «価格の一覧» に表示する */
export function buildPriceList(
	sections: readonly MenuSection[],
	items: readonly Pick<MenuItem, "id" | "sectionId" | "sortOrder">[],
	dishes: readonly GuestDish[],
	cards: readonly Pick<DishCard, "id">[],
	language = "ja",
): { id: string | null; name: string | null; dishes: readonly GuestDish[] }[] {
	const shown = new Set(cards.map((card) => card.id));
	const dishOf = new Map(dishes.map((dish) => [dish.id, dish]));
	return groupItems(sections, items)
		.map(({ section, items: rows }) => ({
			id: section?.id ?? null,
			name: section && localized(section, language).name,
			dishes: rows.flatMap((row) => (shown.has(cardIdOf.item(row.id)) ? [] : (dishOf.get(row.id) ?? []))),
		}))
		.filter((group) => group.dishes.length > 0);
}

// ---- 絞り込み ----

export const DISH_FILTERS = ["lunch", "dinner", "drink"] as const;
export type DishFilter = (typeof DISH_FILTERS)[number];
type Filterable = { servingSlots: readonly ServingSlot[]; isDrink: boolean };
/** 絞り込みに一致するか。終日の料理は、ランチとディナーの両方に含める */
export const matchesFilter = (dish: Filterable, filter: DishFilter): boolean =>
	filter === "drink" ? dish.isDrink : dish.servingSlots.length === 0 || dish.servingSlots.includes(filter);
/** 表示する絞り込み。提供の時間帯が 2 種類以上か、飲み物がある場合だけ。空なら絞り込みを表示しない */
export function dishFiltersOf(dishes: readonly GuestDish[], cards: readonly Filterable[] = []): DishFilter[] {
	const kinds = new Set<string>(
		dishes.flatMap(({ servingSlots }): readonly string[] => (servingSlots.length > 0 ? servingSlots : ["all_day"])),
	);
	const all = [...dishes, ...cards];
	const drinks = all.filter((dish) => dish.isDrink).length;
	return [
		...(kinds.size >= 2 ? (["lunch", "dinner"] as const) : []),
		// 飲み物だけの店舗では、絞り込んでも «すべて» と同じになる
		...(drinks > 0 && drinks < all.length ? (["drink"] as const) : []),
	];
}
