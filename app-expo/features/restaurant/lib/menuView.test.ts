import type { PublicMenus } from "@shared/contracts/menus";
import { countItems, highlightsOf } from "@/features/restaurant/lib/menuView";

const item = (id: string, over: object = {}) => ({ id, image: null, isSignature: false, isSoldOut: false, ...over });
const menus = {
	menus: [
		{
			sections: [
				{ items: [item("plain"), item("soldOut", { isSignature: true, image: {}, isSoldOut: true })] },
				{ items: [item("photo", { image: {} }), item("signature", { isSignature: true })] },
			],
		},
	],
	updatedMs: null,
} as unknown as PublicMenus;

describe("店のページに出す品", () => {
	it("看板 → 写真あり → 残り → 売り切れ の順", () => {
		expect(highlightsOf(menus, 4).map(({ id }) => id)).toEqual(["signature", "photo", "plain", "soldOut"]);
		expect(highlightsOf(menus, 2)).toHaveLength(2);
		expect(countItems(menus)).toBe(4);
	});
});
