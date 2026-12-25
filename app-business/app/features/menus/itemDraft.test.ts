import type { MenuDetail } from "@shared/contracts/menus";
import type { MenuItem } from "@shared/domain/menu";
import { describe, expect, it } from "vitest";
import { applyLayout, previousValues } from "./api";
import { DEMO_MENU } from "./demo";
import { changedFields, changeOf, draftOf, emptyDraft, problemsOf, type DraftPhoto } from "./itemDraft";

const item: MenuItem = {
	...DEMO_MENU.items[0],
	name: "鶏の唐揚げ",
	priceAmount: 680,
	allergenStatus: "listed",
	allergens: ["wheat", "chicken"],
	mayContain: [],
	labels: ["popular"],
};

describe("品の直し", () => {
	it("触っていなければ何も送らない", () => {
		expect(changedFields(draftOf(item), draftOf(item))).toEqual([]);
	});
	it("選んだ順が変わっただけでは «変わった» にしない", () => {
		const after = { ...draftOf(item), allergens: ["chicken", "wheat"] as MenuItem["allergens"] };
		expect(changedFields(draftOf(item), after)).toEqual([]);
	});
	it("変えた項目だけを送る", () => {
		const after = { ...draftOf(item), priceAmount: 720, description: "  にんにく醤油  " };
		const fields = changedFields(draftOf(item), after);
		expect(changeOf(after, fields)).toEqual({ priceAmount: 720, description: "にんにく醤油" });
	});
	it("«入っていない» に変えたら、選んであった品目を残さない", () => {
		const after = { ...draftOf(item), allergenStatus: "none" as const };
		expect(changeOf(after, changedFields(draftOf(item), after))).toEqual({
			allergenStatus: "none",
			allergens: [],
			mayContain: [],
		});
	});
	it("名前が無い・«書く» を選んで空・時間が片方だけ、は保存の前に言う", () => {
		const draft = emptyDraft(null);
		expect(problemsOf(draft)).toEqual({ name: "needName", category: "needCategory" });
		const tendon = { ...draft, name: "天丼", dishCategory: { id: "Q1", name: "天丼" } };
		expect(problemsOf(tendon)).toEqual({});
		expect(problemsOf({ ...tendon, allergenStatus: "listed" })).toEqual({ allergy: "needAllergens" });
		expect(problemsOf({ ...tendon, serveFromMinute: 660 })).toEqual({ serveTime: "serveBoth" });
		expect(problemsOf({ ...tendon, serveFromMinute: 900, serveUntilMinute: 660 })).toEqual({
			serveTime: "serveOrder",
		});
	});
	it("写真は並び順のまま送り、送信が終わらないうちは保存させない", () => {
		const photo = (key: string, input: DraftPhoto["input"], error: string | null = null): DraftPhoto => ({
			key,
			url: null,
			input,
			source: null,
			error,
			warnings: [],
		});
		const before = draftOf({ ...item, photos: [{ id: "a", thumbnailUrl: "/a", imageUrl: "/a" }] });
		const after = { ...before, photos: [photo("b", { uploadPath: "p" }), ...before.photos] };
		expect(changeOf(after, changedFields(before, after))).toEqual({ photos: [{ uploadPath: "p" }, { id: "a" }] });
		expect(problemsOf(after)).toEqual({});
		expect(problemsOf({ ...after, photos: [photo("c", null)] })).toEqual({ photo: "photoSending" });
		expect(problemsOf({ ...after, photos: [photo("c", null), photo("d", null, "失敗")] })).toEqual({
			photo: "photoFailed",
		});
	});
	it("元に戻す値は、変えた項目だけ・変える前の値", () => {
		expect(previousValues(item, { priceAmount: 720, isHidden: true })).toEqual({
			priceAmount: 680,
			isHidden: item.isHidden,
		});
		expect(previousValues(item, { isDeleted: true })).toEqual({ isDeleted: false });
	});
});

describe("並べ替えを先に画面へ当てる", () => {
	const detail: MenuDetail = {
		...DEMO_MENU,
		items: [
			{ ...item, id: "a", sectionId: "s1", sortOrder: 0 },
			{ ...item, id: "b", sectionId: "s1", sortOrder: 1 },
			{ ...item, id: "c", sectionId: "s2", sortOrder: 0 },
		],
	};
	it("品を別の区分の間へ動かす。送っていない区分の品はそのまま", () => {
		const { items } = applyLayout(detail, { groups: [{ sectionId: "s2", itemIds: ["c", "a"] }] });
		expect(items.map(({ id, sectionId, sortOrder }) => [id, sectionId, sortOrder])).toEqual([
			["a", "s2", 1],
			["b", "s1", 1],
			["c", "s2", 0],
		]);
	});
});
