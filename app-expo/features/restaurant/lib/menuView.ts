import type { PublicMenus } from "@shared/contracts/menus";
import type { PublicMenuItem } from "@shared/domain/menu";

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
