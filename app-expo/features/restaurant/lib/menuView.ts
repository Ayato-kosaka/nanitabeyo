import type { PublicMenus } from "@shared/contracts/menus";
import type { MenuPhoto, PublicMenuItem } from "@shared/domain/menu";
import type { BookingFormat } from "@/features/booking/lib/format";
import i18n from "@/lib/i18n";

const itemsOf = ({ menus }: PublicMenus): PublicMenuItem[] =>
	menus.flatMap(({ sections }) => sections.flatMap(({ items }) => items));
export const hasItems = (menus: PublicMenus | null): menus is PublicMenus =>
	menus !== null && itemsOf(menus).length > 0;
export const hasMenuPhotos = (menus: PublicMenus | null): boolean =>
	menus !== null && itemsOf(menus).some((item) => photosOf(item).length > 0);

/** 品目の写真。`photos` を返さない版の API では、先頭の 1 枚だけを使う */
export function photosOf({ id, photos, image }: PublicMenuItem): readonly MenuPhoto[] {
	if ((photos as readonly MenuPhoto[] | undefined)?.length) return photos;
	return image ? [{ id, thumbnailUrl: image.thumbUrl, imageUrl: image.mediumUrl }] : [];
}

/** 写真のある品目を並べる順。看板の品目を先頭に、売り切れを最後にし、同じ組の中は店舗が決めた順のまま */
export const picturedOf = ({ sections }: PublicMenus["menus"][number]): PublicMenuItem[] =>
	sections
		.flatMap(({ items }) => items)
		.filter((item) => photosOf(item).length > 0)
		.sort((a, b) => Number(a.isSoldOut) - Number(b.isSoldOut) || Number(b.isSignature) - Number(a.isSignature));

export const menuPriceText = (item: PublicMenuItem, format: Pick<BookingFormat, "money">): string =>
	item.price !== null
		? `${format.money(item.price, item.currency)}${item.priceNote ? ` ${item.priceNote}` : ""}`
		: (item.priceNote ?? i18n.t("Restaurant.detail.menu.askPrice"));
