import type { MenuCatalog } from "@shared/contracts/menus";
import type { MenuItem } from "@shared/domain/menu";

/** デモの店舗の料理。価格は、実在の店舗と関係のない見本 */
const SECTIONS = ["おすすめ", "焼き物", "揚げ物", "ご飯もの", "飲み物"].map((name, index) => ({
	id: `00000000-0000-4000-8000-0000000d01${String(index).padStart(2, "0")}`,
	name,
	translations: {},
	sortOrder: index,
}));
const ROWS: readonly [section: number, name: string, price: number | null, extra?: Partial<MenuItem>][] = [
	[0, "刺身の盛り合わせ", 1480, { description: "当日に入荷した魚を 5 種", isSignature: true, labels: ["recommended"] }],
	[0, "本日の焼き魚", null, { priceNote: "時価", servingSlots: ["dinner"] }],
	[1, "ねぎま", 190],
	[1, "つくね", 220, { description: "卵黄を添えて提供します" }],
	[1, "皮", 170],
	[1, "せせり", 210, { soldOutSlots: ["lunch"] }],
	[2, "鶏の唐揚げ", 680, { labels: ["popular"], lunchPriceAmount: 580 }],
	[2, "唐揚げ定食", 950, { servingSlots: ["lunch"] }],
	[2, "フライドポテト", 480],
	[3, "鯛の土鍋ご飯", 1680, { description: "炊き上がりまで 30 分ほど", servingSlots: ["dinner"] }],
	[3, "焼きおにぎり", 320],
	[4, "生ビール", 580, { isAlcohol: true }],
	[4, "レモンサワー", 460, { isAlcohol: true }],
	[4, "ジンジャーエール", 380],
];
const items = ROWS.map(
	([section, name, priceAmount, extra], index): MenuItem => ({
		id: `00000000-0000-4000-8000-0000000d02${String(index).padStart(2, "0")}`,
		sectionId: SECTIONS[section].id,
		name,
		description: null,
		priceAmount,
		lunchPriceAmount: null,
		takeoutPriceAmount: null,
		deliveryPriceAmount: null,
		priceCurrency: "JPY",
		priceIncludesTax: true,
		isAlcohol: false,
		priceNote: null,
		media: [],
		allergenStatus: "unchecked",
		allergens: [],
		mayContain: [],
		allergenCheckedMs: null,
		labels: [],
		isSignature: false,
		stock: "available",
		soldOutSlots: [],
		isPublished: true,
		listedFrom: null,
		listedUntil: null,
		servingSlots: [],
		serveFromMinute: null,
		serveUntilMinute: null,
		translations: {},
		dishCategory: { id: `demo-${index}`, name },
		options: [],
		sortOrder: index,
		lockNo: 0,
		...extra,
	}),
);

export const DEMO_CATALOG: MenuCatalog = {
	sections: SECTIONS,
	items,
	tax: { standard: 1000, food: 800 },
	serviceDate: "2000-01-01",
	pausedSlots: [],
	canPublish: true,
	isLinked: true,
};
