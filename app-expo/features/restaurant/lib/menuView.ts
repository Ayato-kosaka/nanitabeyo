import type { AllergenStatus, MenuOption } from "@shared/domain/menu";
import type { StoreImage } from "@shared/domain/storeImage";

/**
 * 店舗詳細の «メニュー» の区画と、その一覧の画面が表示する形。
 *
 * #2377 【設計】この形を返す API（`GET /v1/restaurants/:id/menus`）は、料理の単位の `GET /v1/restaurants/:id/dishes`
 * （@shared/contracts/dishes）に置き換わった。以前の API は 404 を返すため、区画は表示されない。表示の作り直しは
 * 一般向けアプリの画面の子チケットで行うため、ここでは画面の型だけを残す。画面を作り直すときに、この型も廃止する。
 */
export type PublicMenuItem = {
	id: string;
	name: string;
	description: string | null;
	/** 税込。null の場合は priceNote を表示する */
	price: number | null;
	currency: string;
	priceNote: string | null;
	image: StoreImage | null;
	isSoldOut: boolean;
	/** この時間だけ提供する料理。営業日の 0 時からの分 */
	serveFromMinute: number | null;
	serveUntilMinute: number | null;
	isSignature: boolean;
	allergens: { status: AllergenStatus; contains: readonly string[]; mayContain: readonly string[] };
	options: readonly Pick<MenuOption, "kind" | "name" | "priceDelta">[];
};
export type MenuKind = "regular" | "lunch" | "dinner" | "drink" | "course" | "seasonal" | "takeout";
export type PublicMenu = {
	id: string;
	kind: MenuKind;
	name: string;
	description: string | null;
	validUntil: string | null;
	/** name が null の区分は、見出しを付けない */
	sections: readonly { id: string | null; name: string | null; items: readonly PublicMenuItem[] }[];
};
export type PublicMenus = { menus: readonly PublicMenu[]; updatedMs: number | null };

/** 店のページに出す品。看板の品 → 写真のある品 → 残り。売り切れは後ろ */
export function highlightsOf({ menus }: PublicMenus, count: number): PublicMenuItem[] {
	const items = menus.flatMap(({ sections }) => sections.flatMap((section) => section.items));
	const rank = (item: PublicMenuItem) => (item.isSoldOut ? 4 : 0) + (item.isSignature ? 0 : 2) + (item.image ? 0 : 1);
	return items
		.map((item, index) => ({ item, index }))
		.sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index)
		.slice(0, count)
		.map(({ item }) => item);
}
export const countItems = ({ menus }: PublicMenus): number =>
	menus.reduce((sum, { sections }) => sum + sections.reduce((part, { items }) => part + items.length, 0), 0);
