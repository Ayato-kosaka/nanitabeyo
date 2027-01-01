import type { MenuCatalog } from "@shared/contracts/menus";
import type { MenuItem, MenuMedia } from "@shared/domain/menu";
import { describe, expect, it } from "vitest";
import { applyLayout, previousValues } from "./api";
import { DEMO_CATALOG } from "./demo";
import {
	changedFields,
	changeOf,
	blankOption,
	clashingFields,
	invalidAmountFieldsOf,
	draftOf,
	emptyDraft,
	enterAmount,
	previewOf,
	priceDeltaOf,
	problemsOf,
	readableOf,
	withFields,
	withoutHiddenInvalidAmounts,
	type DraftMedia,
} from "./itemDraft";
import { stockAfter, stockAfterAll, stockChoiceOf, stockStepsTo } from "./serving";

const item: MenuItem = {
	...DEMO_CATALOG.items[0],
	name: "鶏の唐揚げ",
	dishCategory: { id: "Q1", name: "唐揚げ" },
	priceAmount: 680,
	allergenStatus: "listed",
	allergens: ["wheat", "chicken"],
	mayContain: [],
	labels: ["popular"],
};
const saved = (id: string, part: Partial<MenuMedia> = {}): MenuMedia => ({
	id,
	kind: "photo",
	thumbnailUrl: `/${id}`,
	imageUrl: `/${id}`,
	video: null,
	...part,
});
const media = (key: string, part: Partial<DraftMedia> = {}): DraftMedia => ({
	key,
	url: null,
	input: null,
	source: null,
	video: null,
	error: null,
	warnings: [],
	...part,
});

describe("料理の変更", () => {
	it("変更がなければ何も送信しない", () => {
		expect(changedFields(draftOf(item), draftOf(item))).toEqual([]);
	});
	it("選択した順が変わっただけでは、変更として扱わない", () => {
		const after = { ...draftOf(item), allergens: ["chicken", "wheat"] as MenuItem["allergens"] };
		expect(changedFields(draftOf(item), after)).toEqual([]);
	});
	it("変更した項目だけを送信する。ランチとディナーの価格は 1 組で送信する", () => {
		const before = draftOf({ ...item, lunchPriceAmount: 650 });
		const after = { ...before, priceAmount: 720, description: "  にんにく醤油  " };
		expect(changeOf(after, changedFields(before, after))).toEqual({
			priceAmount: 720,
			lunchPriceAmount: 650,
			description: "にんにく醤油",
		});
		const cleared = { ...before, priceAmount: null, lunchPriceAmount: null, hasLunchPrice: false };
		expect(changeOf(cleared, changedFields(before, cleared))).toEqual({ priceAmount: null, lunchPriceAmount: null });
	});
	it("アレルギーを «使用していない» に変更した場合は、選択していた品目を残さない", () => {
		const after = { ...draftOf(item), allergenStatus: "none" as const };
		expect(changeOf(after, changedFields(draftOf(item), after))).toEqual({
			allergenStatus: "none",
			allergens: [],
			mayContain: [],
		});
	});
	it("公開する料理には、料理名と料理の種類が必要。非公開であれば料理名だけで保存できる", () => {
		const draft = emptyDraft(null);
		expect(problemsOf(draft)).toEqual({ name: "needName", category: "needCategory" });
		expect(problemsOf({ ...draft, name: "天丼", isPublished: false })).toEqual({});
		const tendon = { ...draft, name: "天丼", dishCategory: { id: "Q1", name: "天丼" } };
		expect(problemsOf(tendon)).toEqual({});
		// 写真・動画は料理の種類ごとに保存するため、非公開でも種類が必要
		const hidden = { ...draft, name: "天丼", isPublished: false, media: [media("a", { input: { id: "a" } })] };
		expect(problemsOf(hidden)).toEqual({ category: "needMediaCategory" });
		expect(problemsOf({ ...tendon, allergenStatus: "listed" })).toEqual({ allergy: "needAllergens" });
		expect(problemsOf({ ...tendon, serveFromMinute: 660 })).toEqual({ serveTime: "serveBoth" });
		expect(problemsOf({ ...tendon, serveFromMinute: 900, serveUntilMinute: 660 })).toEqual({
			serveTime: "serveOrder",
		});
		expect(problemsOf({ ...tendon, listedFrom: "2026-12-10", listedUntil: "2026-12-01" })).toEqual({
			period: "periodOrder",
		});
	});
	it("写真と動画は並び順のまま送信し、送信の完了までは保存できない", () => {
		const before = draftOf({ ...item, media: [saved("a")] });
		const film = { videoPath: "v", uploadPath: "c" };
		const after = { ...before, media: [media("b", { input: film }), ...before.media] };
		expect(changeOf(after, changedFields(before, after))).toEqual({ media: [film, { id: "a" }] });
		expect(problemsOf(after)).toEqual({});
		expect(problemsOf({ ...after, media: [media("c")] })).toEqual({ media: "mediaSending" });
		expect(problemsOf({ ...after, media: [media("c"), media("d", { error: "失敗" })] })).toEqual({
			media: "mediaFailed",
		});
	});
	it("続けて登録する場合は、税・酒類・時間帯・公開の状態だけを引き継ぐ", () => {
		const like = { ...draftOf(item), priceIncludesTax: false, servingSlots: ["lunch"] as const, isPublished: false };
		expect(emptyDraft("s1", like)).toMatchObject({
			sectionId: "s1",
			name: "",
			priceAmount: null,
			dishCategory: null,
			priceIncludesTax: false,
			servingSlots: ["lunch"],
			isPublished: false,
		});
	});
	it("ほかの担当者の変更に、自分が変更した項目だけを重ねる", () => {
		const theirs = { ...draftOf(item), priceAmount: 700, description: "秘伝のたれ" };
		const mine = { ...draftOf(item), priceAmount: 720, name: "唐揚げ" };
		expect(withFields(theirs, mine, ["name"])).toMatchObject({
			name: "唐揚げ",
			priceAmount: 700,
			description: "秘伝のたれ",
		});
	});
});

describe("ランチの価格だけの登録", () => {
	it("ランチとディナーの両方に提供する料理で、ディナーの価格が空欄の場合だけ、理由を示す", () => {
		const draft = { ...draftOf(item), priceAmount: null, lunchPriceAmount: 580, hasLunchPrice: true };
		expect(problemsOf(draft)).toMatchObject({ price: "needPrice" });
		expect(problemsOf({ ...draft, servingSlots: ["lunch"] })).not.toHaveProperty("price");
		expect(problemsOf({ ...draft, servingSlots: ["dinner"] })).not.toHaveProperty("price");
		expect(problemsOf({ ...draft, priceAmount: 680 })).not.toHaveProperty("price");
	});
	it("価格の無い料理にランチの価格だけを入力した場合も、変更として扱う", () => {
		const before = draftOf({ ...item, priceAmount: null, priceNote: "時価" });
		expect(changedFields(before, { ...before, lunchPriceAmount: 580, hasLunchPrice: true })).toEqual(["price"]);
	});
	it("ランチの価格の欄を追加しただけでは、変更として扱わない", () => {
		const before = draftOf(item);
		expect(changedFields(before, { ...before, hasLunchPrice: true })).toEqual([]);
	});
});

describe("ほかの担当者の変更との重複", () => {
	it("同じ項目を変更した場合だけ、重複とする", () => {
		expect(clashingFields(["name", "price"], ["price", "description"])).toEqual(["price"]);
		expect(clashingFields(["name"], ["price", "slots"])).toEqual([]);
	});
	it("提供する時間帯と価格は、片方ずつの変更でも、両方を重複とする", () => {
		expect(clashingFields(["slots"], ["price"]).sort()).toEqual(["price", "slots"]);
		expect(clashingFields(["price", "name"], ["slots", "labels"]).sort()).toEqual(["price", "slots"]);
	});
	it("現在の内容を残す場合は、ランチの価格の欄も、残した内容に合わせる", () => {
		const mine = { ...draftOf(item), servingSlots: ["lunch"] as const };
		const theirs = draftOf({ ...item, lunchPriceAmount: 580 });
		expect(withFields(mine, theirs, ["price"])).toMatchObject({ lunchPriceAmount: 580, hasLunchPrice: true });
	});
});

describe("登録できない金額を入力したままの価格", () => {
	const saved = draftOf({ ...item, servingSlots: [], lunchPriceAmount: 580, takeoutPriceAmount: 650 });
	const enter = (
		draft: typeof saved,
		...[key, value, isInvalid]: [Parameters<typeof enterAmount>[1], number | null, boolean]
	) => ({
		...draft,
		...enterAmount(draft, key, value, isInvalid, isInvalid ? "58.5" : String(value)),
	});

	it("登録できる金額に修正するまで、その項目を保存できないものとして扱う", () => {
		const wrong = enter(enter(saved, "lunchPriceAmount", 580, true), "takeoutPriceAmount", 650, true);
		expect(invalidAmountFieldsOf(wrong)).toEqual(["price", "takeoutPrice"]);
		expect(invalidAmountFieldsOf(enter(wrong, "lunchPriceAmount", 600, false))).toEqual(["takeoutPrice"]);
		expect(invalidAmountFieldsOf({ ...saved, options: [{ ...blankOption(), invalidAmount: "58.5" }] })).toEqual([
			"options",
		]);
		expect(invalidAmountFieldsOf(saved)).toEqual([]);
	});
	it("見本と保存の前の説明には、切り捨てた金額も、その前に入力した金額も使わず、保存済みの価格を使う", () => {
		const entered = enter(saved, "lunchPriceAmount", 600, false);
		expect(readableOf(entered, saved).lunchPriceAmount).toBe(600);
		expect(readableOf(enter(entered, "lunchPriceAmount", 600, true), saved).lunchPriceAmount).toBe(580);
	});
	it("時間帯の変更やランチの価格の削除で欄が無くなると、保存を止めない", () => {
		const wrong = enter(enter(saved, "lunchPriceAmount", 580, true), "priceAmount", 680, true);
		expect(withoutHiddenInvalidAmounts(wrong)).toBe(wrong);
		expect(withoutHiddenInvalidAmounts({ ...wrong, servingSlots: ["lunch"] }).invalidAmounts).toEqual({
			lunchPriceAmount: "58.5",
		});
		expect(withoutHiddenInvalidAmounts({ ...wrong, servingSlots: ["dinner"] }).invalidAmounts).toEqual({
			priceAmount: "58.5",
		});
		const removed = { ...wrong, lunchPriceAmount: null, hasLunchPrice: false };
		expect(withoutHiddenInvalidAmounts(removed).invalidAmounts).toEqual({ priceAmount: "58.5" });
	});
	it("サイズ・追加の行の、画面だけで使う値と、何も入力していない行を送信しない", () => {
		const options = [{ ...blankOption(), name: "大盛り", amount: 300 }, blankOption()];
		expect(changeOf({ ...saved, options }, ["options"])).toEqual({
			options: [{ kind: "size", name: "大盛り", priceDelta: 300, servingSlot: null }],
		});
	});
});

describe("サイズ・追加の減算", () => {
	const less = { ...item, options: [{ kind: "size", name: "小", priceDelta: -100, servingSlot: null }] } as MenuItem;
	const deltaOf = (option: Partial<ReturnType<typeof blankOption>>) => priceDeltaOf({ ...blankOption(), ...option });
	it("金額が空欄・0 円の間も、減算の選択を保つ", () => {
		// 減算を先に選択してから入力する
		expect(deltaOf({ isReduction: true })).toBe(0);
		expect(deltaOf({ isReduction: true, amount: 100 })).toBe(-100);
		// 登録済みの減算の金額を消すか、0 円にしてから入力し直す
		const [saved] = draftOf(less).options;
		expect(saved).toMatchObject({ amount: 100, isReduction: true });
		for (const amount of [null, 0]) {
			const passed = { ...saved, amount };
			expect(Object.is(priceDeltaOf(passed), 0)).toBe(true);
			expect(priceDeltaOf({ ...passed, amount: 150 })).toBe(-150);
		}
	});
	it("登録済みの減算は、変更しなければ送信しない", () => {
		expect(changedFields(draftOf(less), draftOf(less))).toEqual([]);
	});
	it("金額が無いまま減算を選択しただけでは、変更として扱わない", () => {
		const free = draftOf({ ...less, options: [{ ...less.options[0], priceDelta: 0 }] });
		const chosen = { ...free, options: [{ ...free.options[0], isReduction: true }] };
		expect(changedFields(free, chosen)).toEqual([]);
	});
});

describe("価格に誤り・未入力・未選択がある間の、お客様への表示の見本", () => {
	const saved = draftOf({ ...item, servingSlots: ["dinner"], lunchPriceAmount: null, takeoutPriceAmount: 650 });
	const entered: typeof saved = {
		...saved,
		name: "若鶏の唐揚げ",
		servingSlots: [],
		priceAmount: null,
		lunchPriceAmount: 580,
		hasLunchPrice: true,
		priceIncludesTax: !saved.priceIncludesTax,
		takeoutPriceAmount: 700,
	};
	it("価格の全体と提供する時間帯を保存済みの内容にし、ほかの項目は入力した内容を表示する", () => {
		expect(previewOf(entered, saved, { hasPriceProblem: true, isNew: false })).toEqual({
			...saved,
			name: "若鶏の唐揚げ",
		});
	});
	it("登録前の料理では価格を表示せず、時間帯は入力した内容のままとする", () => {
		const blank = emptyDraft(null);
		const shown = previewOf({ ...entered, servingSlots: ["lunch"] }, blank, { hasPriceProblem: true, isNew: true });
		expect(shown).toMatchObject({
			name: "若鶏の唐揚げ",
			servingSlots: ["lunch"],
			priceAmount: null,
			lunchPriceAmount: null,
			takeoutPriceAmount: null,
		});
	});
	it("サイズ・追加の金額だけに誤りがある場合は、サイズ・追加だけを保存済みの内容にする", () => {
		const options = [{ ...blankOption(), name: "大盛り", amount: 300, invalidAmount: "30.5" }];
		expect(previewOf({ ...entered, options }, saved, { hasPriceProblem: false, isNew: false })).toEqual({
			...entered,
			options: saved.options,
		});
	});
	it("誤りが無い場合は、入力した内容をそのまま表示する", () => {
		expect(previewOf(entered, saved, { hasPriceProblem: false, isNew: false })).toEqual(entered);
	});
});

describe("名前が無く、金額だけを入力したサイズ・追加", () => {
	const saved = draftOf({ ...item, options: [] });
	const nameless = { ...saved, options: [{ ...blankOption(), amount: 100 }] };
	it("通知なしに除かず、保存していない変更として扱い、名前を入力するまで保存しない", () => {
		expect(changedFields(saved, nameless)).toEqual(["options"]);
		expect(problemsOf(nameless).options).toBe("needOptionName");
		const named = { ...nameless, options: [{ ...nameless.options[0], name: "大盛り" }] };
		expect(problemsOf(named).options).toBeUndefined();
	});
	it("何も入力していない行は、保存を止めない", () => {
		const blank = { ...saved, options: [blankOption()] };
		expect(changedFields(saved, blank)).toEqual([]);
		expect(problemsOf(blank).options).toBeUndefined();
	});
});

describe("直後の取り消し", () => {
	it("変更した項目だけを、変更前の値に戻す", () => {
		expect(previousValues(item, { priceAmount: 720, listedFrom: "2026-12-01", listedUntil: null })).toEqual({
			priceAmount: 680,
			listedFrom: item.listedFrom,
			listedUntil: item.listedUntil,
		});
	});
	it("削除すると非公開になるため、取り消しでは公開の状態も戻す", () => {
		expect(previousValues({ ...item, isPublished: true }, { isDeleted: true })).toEqual({
			isDeleted: false,
			isPublished: true,
		});
	});
});

describe("売り切れの取り消し", () => {
	it("ランチのみ・ディナーのみを含むどの操作も、取り消すと元の状態に戻る", () => {
		const at = { stock: "available", soldOutSlots: [], servingSlots: [] } as const;
		const operations = [
			["available", null],
			["today", null],
			["today", "lunch"],
			["today", "dinner"],
			["until_back", null],
		] as const;
		for (const [state, slot] of operations)
			for (const [nextState, nextSlot] of operations) {
				const before = stockAfter({ ...at }, { state, slot });
				const after = { ...at, ...stockAfter({ ...at, ...before }, { state: nextState, slot: nextSlot }) };
				const undone = stockAfterAll(after, stockStepsTo(stockChoiceOf(before), after));
				expect([state, slot, nextState, nextSlot, undone]).toEqual([state, slot, nextState, nextSlot, before]);
			}
	});
});

describe("並べ替え", () => {
	const catalog: MenuCatalog = {
		...DEMO_CATALOG,
		items: [
			{ ...item, id: "a", sectionId: "s1", sortOrder: 0 },
			{ ...item, id: "b", sectionId: "s1", sortOrder: 1 },
			{ ...item, id: "c", sectionId: "s2", sortOrder: 0 },
		],
	};
	it("料理を別の見出しへ移動する。送信していない見出しの料理は変わらない", () => {
		const { items } = applyLayout(catalog, { groups: [{ sectionId: "s2", itemIds: ["c", "a"] }] });
		expect(items.map(({ id, sectionId, sortOrder }) => [id, sectionId, sortOrder])).toEqual([
			["a", "s2", 1],
			["b", "s1", 1],
			["c", "s2", 0],
		]);
	});
});
