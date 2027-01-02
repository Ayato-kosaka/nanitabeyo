import type { MenuItem } from "@shared/domain/menu";
import { describe, expect, it } from "vitest";
import { countsOf, matchesFilters, parseFilters, type Filter } from "./catalog";
import { DEMO_CATALOG } from "./demo";

const TODAY = "2026-12-10";
const photo = { id: "p", kind: "photo", thumbnailUrl: "/p", imageUrl: "/p", video: null } as const;
const video = {
	id: "v",
	kind: "video",
	thumbnailUrl: "/v",
	imageUrl: "/v",
	video: { status: "completed", durationMs: 12_000 },
} as unknown as MenuItem["media"][number];
const dish = (part: Partial<MenuItem> = {}): MenuItem => ({
	...DEMO_CATALOG.items[2],
	isPublished: true,
	media: [photo],
	dishCategory: { id: "Q1", name: "焼き鳥" },
	priceAmount: 190,
	...part,
});
const matches = (part: Partial<MenuItem>, ...filters: Filter[]) => matchesFilters(dish(part), filters, TODAY);

describe("料理の一覧の絞り込み", () => {
	it("ランチのみ・ディナーのみは、一方の時間帯だけに提供する料理を抽出する", () => {
		expect(matches({ servingSlots: ["lunch"] }, "lunch")).toBe(true);
		expect(matches({ servingSlots: [] }, "lunch")).toBe(false);
		expect(matches({ servingSlots: ["lunch", "dinner"] }, "lunch")).toBe(false);
		expect(matches({ servingSlots: ["dinner"] }, "dinner")).toBe(true);
	});
	it("売り切れには、ランチだけ・ディナーだけの売り切れを含める", () => {
		expect(matches({ stock: "available", soldOutSlots: [] }, "soldOut")).toBe(false);
		expect(matches({ stock: "available", soldOutSlots: ["lunch"] }, "soldOut")).toBe(true);
		expect(matches({ stock: "until_back", soldOutSlots: [] }, "soldOut")).toBe(true);
		const items = [dish({ soldOutSlots: ["dinner"] }), dish({ stock: "today" }), dish()];
		expect(items.filter((item) => matchesFilters(item, ["soldOut"], TODAY))).toHaveLength(2);
	});
	it("動画だけの料理は «写真なし» に含める", () => {
		expect(matches({ media: [video] }, "noPhoto")).toBe(true);
		expect(matches({ media: [photo, video] }, "noPhoto")).toBe(false);
	});
	it("複数の条件は、すべてに一致する料理を抽出する", () => {
		expect(matches({ isPublished: false, dishCategory: null }, "unpublished", "uncategorized")).toBe(true);
		expect(matches({ isPublished: false }, "unpublished", "uncategorized")).toBe(false);
	});
	it("掲載期間は店舗の営業日で判定する", () => {
		expect(matches({ listedFrom: "2026-12-11" }, "outOfPeriod")).toBe(true);
		expect(matches({ listedUntil: TODAY }, "outOfPeriod")).toBe(false);
	});
	it("URL の不明な条件は無視する", () => {
		expect(parseFilters("lunch,unknown,soldOut")).toEqual(["lunch", "soldOut"]);
		expect(parseFilters(null)).toEqual([]);
	});
});

describe("登録の状況", () => {
	it("公開中の料理だけを数え、動画は写真の枚数に含めない", () => {
		const items = [dish({ media: [photo, video] }), dish({ priceAmount: null }), dish({ isPublished: false })];
		expect(countsOf(items)).toEqual({ all: 3, published: 2, priced: 1, photos: 2 });
	});
});
