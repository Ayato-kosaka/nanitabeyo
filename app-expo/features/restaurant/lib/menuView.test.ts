import type { PublicMenus } from "@shared/contracts/menus";
import type { PublicMenuItem } from "@shared/domain/menu";
import { hasItems, hasMenuPhotos, photosOf, picturedOf } from "@/features/restaurant/lib/menuView";

const IMAGE = { thumbUrl: "https://cdn/thumb", mediumUrl: "https://cdn/medium" };
const PHOTO = { id: "p", thumbnailUrl: "https://cdn/t", imageUrl: "https://cdn/i" };
const item = (id: string, over: object = {}) =>
	({ id, image: null, photos: [], isSignature: false, isSoldOut: false, ...over }) as unknown as PublicMenuItem;
const menusOf = (...items: PublicMenuItem[]) =>
	({ menus: [{ sections: [{ items }] }], updatedMs: null }) as unknown as PublicMenus;

describe("#2235 「メニュー」のタブに並べる品目", () => {
	it("写真のある品目を、看板 → 登録順 → 売り切れ の順に並べる", () => {
		const menus = menusOf(
			item("plain"),
			item("soldOut", { photos: [PHOTO], isSignature: true, isSoldOut: true }),
			item("first", { photos: [PHOTO] }),
			item("second", { photos: [PHOTO] }),
			item("signature", { photos: [PHOTO], isSignature: true }),
		);
		expect(picturedOf(menus.menus[0]!).map(({ id }) => id)).toEqual(["signature", "first", "second", "soldOut"]);
	});

	it("写真を複数返さない版の API では、1 枚の画像を使う", () => {
		expect(photosOf(item("a", { photos: undefined, image: IMAGE }))).toEqual([
			{ id: "a", thumbnailUrl: IMAGE.thumbUrl, imageUrl: IMAGE.mediumUrl },
		]);
		expect(photosOf(item("b", { photos: [PHOTO], image: IMAGE }))).toEqual([PHOTO]);
	});

	it("品目の有無と、料理の写真の有無を区別する", () => {
		expect(hasItems(null)).toBe(false);
		expect(hasItems(menusOf())).toBe(false);
		expect(hasItems(menusOf(item("a")))).toBe(true);
		expect(hasMenuPhotos(menusOf(item("a")))).toBe(false);
		expect(hasMenuPhotos(menusOf(item("a", { photos: [PHOTO] })))).toBe(true);
	});
});
