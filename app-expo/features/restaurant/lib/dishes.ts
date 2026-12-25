import type { PublicMenu, PublicMenuItem, MenuPhoto } from "@shared/domain/menu";
import type { PublicMenus } from "@shared/contracts/menus";
import type { BookingFormat } from "@/features/booking/lib/format";
import i18n from "@/lib/i18n";
import type { NormalizedDishMediaEntry } from "@/stores/useDishMediaEntriesStore";

/** 店舗が登録した料理。表紙は店舗の写真で、名称と価格は店舗の登録内容 */
export type MenuDish = { kind: "menu"; id: string; item: PublicMenuItem; photos: readonly MenuPhoto[] };
/** 利用者が投稿した料理。料理の種類ごとに 1 枚にまとめ、表紙はいいねが最も多い投稿 */
export type PostedDish = { kind: "posts"; id: string; cover: NormalizedDishMediaEntry; count: number };
export type DishCard = MenuDish | PostedDish;
/** 写真の無い品目。メニューの区分ごとにまとめる */
export type PriceGroup = { key: string; title: string | null; items: readonly PublicMenuItem[] };

/** 品目の写真。`photos` を返さない版の API では、先頭の 1 枚だけを使う */
export function photosOf({ id, photos, image }: PublicMenuItem): readonly MenuPhoto[] {
	if ((photos as readonly MenuPhoto[] | undefined)?.length) return photos;
	return image ? [{ id, thumbnailUrl: image.thumbUrl, imageUrl: image.mediumUrl }] : [];
}

const itemsOf = ({ sections }: PublicMenu): PublicMenuItem[] => sections.flatMap(({ items }) => items);
/** 品目のあるメニュー */
export const filledMenus = (menus: PublicMenus | null): PublicMenu[] =>
	menus?.menus.filter((menu) => itemsOf(menu).length > 0) ?? [];
export const menuTitle = ({ name, kind }: PublicMenu): string => name || i18n.t(`Restaurant.detail.menu.kind.${kind}`);

/**
 * 「この店舗の料理」に並べる料理と、写真の無い品目。
 *
 * #2235 【設計】投稿とメニューを別のタブに分けると、同じ料理が両方に並び、どちらを見ればよいかが分からない。1 つの一覧にまとめる。
 * - 並び: 店舗が登録した料理（看板の品目が先頭） → 利用者の投稿（いいねの多い順） → 飲み物 → 売り切れ
 * - 登録した料理と投稿は、名称が同じでも自動では結び付けない。誤った組み合わせで、別の料理の写真を載せないため
 * - メニュー（ランチなど）を選んでいる間は、そのメニューの品目だけを並べる。投稿がどのメニューのものかは分からない
 *
 * @param posts 利用者の投稿。API の順（いいねの多い順）
 */
export function dishesOf(
	menus: PublicMenus | null,
	posts: readonly NormalizedDishMediaEntry[],
	menuId: string | null,
): { cards: DishCard[]; priceList: PriceGroup[] } {
	const filled = filledMenus(menus);
	const chosen = filled.filter(({ id }) => menuId === null || id === menuId);

	const registered = chosen.flatMap((menu) =>
		itemsOf(menu).flatMap((item) => {
			const photos = photosOf(item);
			const rank = item.isSoldOut ? 4 : menu.kind === "drink" ? 3 : item.isSignature ? 0 : 1;
			return photos.length > 0 ? [{ rank, card: { kind: "menu", id: item.id, item, photos } as DishCard }] : [];
		}),
	);

	const posted = new Map<string, PostedDish>();
	for (const cover of menuId === null ? posts : []) {
		const { id } = cover.dish;
		const card = posted.get(id);
		if (card) card.count += 1;
		else posted.set(id, { kind: "posts", id, cover, count: 1 });
	}

	const cards = [...registered, ...[...posted.values()].map((card) => ({ rank: 2, card: card as DishCard }))]
		// 同じ組の中は元の順のまま
		.sort((a, b) => a.rank - b.rank)
		.map(({ card }) => card);
	const priceList = chosen.flatMap((menu) =>
		menu.sections.flatMap((section, index) => {
			const items = section.items.filter((item) => photosOf(item).length === 0);
			// 区分の名称が無い場合だけ、どのメニューかを書く
			const title = section.name || (filled.length > 1 && menuId === null ? menuTitle(menu) : null);
			return items.length > 0 ? [{ key: `${menu.id}-${section.id ?? index}`, title, items }] : [];
		}),
	);
	return { cards, priceList };
}

export const menuPriceText = (item: PublicMenuItem, format: Pick<BookingFormat, "money">): string =>
	item.price !== null
		? `${format.money(item.price, item.currency)}${item.priceNote ? ` ${item.priceNote}` : ""}`
		: (item.priceNote ?? i18n.t("Restaurant.detail.menu.askPrice"));
