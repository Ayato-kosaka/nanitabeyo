import type { PublicMenus } from "@shared/contracts/menus";
import type { PublicMenuItem } from "@shared/domain/menu";
import { type DishCard, dishesOf, photosOf } from "@/features/restaurant/lib/dishes";
import type { NormalizedDishMediaEntry } from "@/stores/useDishMediaEntriesStore";

const IMAGE = { thumbUrl: "https://cdn/thumb", mediumUrl: "https://cdn/medium" };
const PHOTO = { id: "p", thumbnailUrl: "https://cdn/t", imageUrl: "https://cdn/i" };
const item = (id: string, over: object = {}) =>
	({ id, image: null, photos: [], isSignature: false, isSoldOut: false, ...over }) as unknown as PublicMenuItem;
const pictured = (id: string, over: object = {}) => item(id, { photos: [PHOTO], ...over });
type Section = { id: string | null; name: string | null; items: PublicMenuItem[] };
const sectionOf = (items: PublicMenuItem[], name: string | null = null): Section => ({ id: name, name, items });
const menu = (id: string, sections: Section[], over: object = {}) => ({
	id,
	name: id,
	kind: "main",
	sections,
	...over,
});
const menusOf = (...menus: object[]) => ({ menus, updatedMs: null }) as unknown as PublicMenus;
const post = (id: string, dishId: string) =>
	({ dish_media: { id }, dish: { id: dishId } }) as unknown as NormalizedDishMediaEntry;
const idsOf = (cards: DishCard[]) => cards.map(({ id }) => id);

describe("#2235 「この店舗の料理」に並べる料理", () => {
	it("登録した料理（看板が先頭）→ 利用者の投稿 → 飲み物 → 売り切れ の順に並べる", () => {
		const menus = menusOf(
			menu("drinks", [sectionOf([pictured("beer")])], { kind: "drink" }),
			menu("main", [
				sectionOf([
					item("plain"),
					pictured("soldOut", { isSignature: true, isSoldOut: true }),
					pictured("first"),
					pictured("second"),
					pictured("signature", { isSignature: true }),
				]),
			]),
		);
		const { cards } = dishesOf(menus, [post("m1", "ramen"), post("m2", "gyoza")], null);
		expect(idsOf(cards)).toEqual(["signature", "first", "second", "ramen", "gyoza", "beer", "soldOut"]);
	});

	it("同じ料理の投稿は 1 枚にまとめ、いいねが最も多い投稿を表紙にして、件数を数える", () => {
		const { cards } = dishesOf(null, [post("m1", "ramen"), post("m2", "gyoza"), post("m3", "ramen")], null);
		expect(cards).toEqual([
			{ kind: "posts", id: "ramen", cover: post("m1", "ramen"), count: 2 },
			{ kind: "posts", id: "gyoza", cover: post("m2", "gyoza"), count: 1 },
		]);
	});

	it("メニューを選んでいる間は、そのメニューの品目だけを並べる", () => {
		const menus = menusOf(
			menu("lunch", [sectionOf([pictured("set"), item("rice")])]),
			menu("dinner", [sectionOf([pictured("course")])]),
		);
		const { cards, priceList } = dishesOf(menus, [post("m1", "ramen")], "lunch");
		expect(idsOf(cards)).toEqual(["set"]);
		expect(priceList).toEqual([expect.objectContaining({ title: null, items: [item("rice")] })]);
	});

	it("写真の無い品目は、区分ごとに価格の一覧へまとめる。区分の名称が無い場合は、メニューの名称を示す", () => {
		const menus = menusOf(
			menu("food", [sectionOf([item("edamame"), pictured("yakitori")], "一品料理"), sectionOf([item("rice")])]),
			menu("drinks", [sectionOf([item("beer")])], { kind: "drink" }),
		);
		const { priceList } = dishesOf(menus, [], null);
		expect(priceList.map(({ title, items }) => [title, items.map(({ id }) => id)])).toEqual([
			["一品料理", ["edamame"]],
			["food", ["rice"]],
			["drinks", ["beer"]],
		]);
	});

	it("登録も投稿も無い店舗では、何も並べない", () => {
		expect(dishesOf(null, [], null)).toEqual({ cards: [], priceList: [] });
		expect(dishesOf(menusOf(menu("main", [sectionOf([])])), [], null)).toEqual({ cards: [], priceList: [] });
	});

	it("写真を複数返さない版の API では、1 枚の画像を使う", () => {
		expect(photosOf(item("a", { photos: undefined, image: IMAGE }))).toEqual([
			{ id: "a", thumbnailUrl: IMAGE.thumbUrl, imageUrl: IMAGE.mediumUrl },
		]);
		expect(photosOf(item("b", { photos: [PHOTO], image: IMAGE }))).toEqual([PHOTO]);
	});
});
