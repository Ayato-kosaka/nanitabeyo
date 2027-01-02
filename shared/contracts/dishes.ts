/**
 * #2246 一般向けの «この店の料理» の入出力。1 枚の規則は domain/dishCards.ts が正。
 *
 * 【設計】投稿だけの一覧（`GET /v1/restaurants/:id/dish-media`）は、公開済みのアプリが使用しているため変更しない。
 */
import { z } from "zod";
import type { DishMediaEntry } from "../api/v1/res/dish-media.response";
import type { DishFilter, GuestDish, GuestPrice, MediaOrigin } from "../domain/dishCards";
import type { ServingSlot } from "../domain/menu";
import { idSchema, type Page } from "./common";
import { publicLanguageInput } from "./menus";

/** `GET /v1/restaurants/:id/dishes`。dishCategoryId は、店舗提案で選択した料理の種類 */
export const restaurantDishesInput = publicLanguageInput.extend({ dishCategoryId: z.string().max(40).optional() });

/** 一覧の 1 枚 */
export type DishCardSummary = {
	/** 素材の一覧の取得に使う */
	id: string;
	/** registered: 店舗が登録した料理 / posts: 登録した料理に関連付いていない、同じ種類の投稿 */
	type: "registered" | "posts";
	/** 登録した料理の ID。posts は null */
	menuItemId: string | null;
	/** 店舗 × 料理の種類（`dishes`）。«食べた» の記録と口コミに使う */
	dishId: string;
	dishCategoryId: string;
	/** 料理名。登録が無ければ料理の種類名 */
	name: string;
	/** registered だけ */
	price: GuestPrice | null;
	/** posts だけ。口コミが無ければ null */
	rating: { average: number; count: number } | null;
	cover: {
		dishMediaId: string;
		thumbnailUrl: string | null;
		isVideo: boolean;
		/** added は «店舗が追加» と表示する */
		origin: MediaOrigin;
		/** «PR» を表示する */
		isSponsored: boolean;
	};
	/** 1 枚に含まれる写真・動画・投稿の数 */
	mediaCount: number;
	/** 空は終日 */
	servingSlots: readonly ServingSlot[];
	isDrink: boolean;
	/** «売り切れ» を重ねて表示する */
	isSoldOut: boolean;
	/** 本日売り切れの時間帯。昼だけの売り切れでは isSoldOut は false */
	soldOutSlots: readonly ServingSlot[];
};
export type RestaurantDishes = {
	/** 表示する順 */
	cards: readonly DishCardSummary[];
	/** 写真も投稿も無い料理。見出しの無い料理は name が null */
	priceList: readonly { id: string | null; name: string | null; dishes: readonly GuestDish[] }[];
	/** 表示する絞り込み。空の場合は絞り込みを表示しない */
	filters: readonly DishFilter[];
};

/** `GET /v1/restaurants/:id/dishes/:cardId/media` */
export const dishCardMediaInput = restaurantDishesInput.extend({
	/** 前のページの nextCursor */
	cursor: idSchema.optional(),
	limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type DishCardMedia = Page<{
	/** 素材 1 点ごとの出所 */
	origin: MediaOrigin;
	/** 再生中の表示。price は、店舗が登録した写真・動画だけに入る */
	name: string;
	price: GuestPrice | null;
	/** 投稿の内容。`GET /v1/dish-media?ids=` と同じ形 */
	entry: DishMediaEntry;
}> & {
	card: DishCardSummary;
	/** 説明・サイズ・アレルギーなど。登録した料理だけ */
	dish: GuestDish | null;
};

/** `PUT /v1/dish-media/:id/menu-item`。投稿者が、自身の投稿の料理を選択する。null は選択の取り消し */
export const postMenuItemInput = z.object({ menuItemId: idSchema.nullable() });
export type PostMenuItem = { menuItem: { id: string; name: string } | null };
