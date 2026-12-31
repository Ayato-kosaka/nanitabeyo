import { describe, expect, it } from "vitest";
import { confirmRow, editRow, isWaiting, sectionsOf, toDraftRow, toNewItems } from "./draft";

const row = (part: Partial<Parameters<typeof toDraftRow>[0]> = {}, read?: Parameters<typeof toDraftRow>[1]) =>
	toDraftRow(
		{
			id: "a",
			page: 0,
			section: "焼き物",
			name: "つくね",
			description: null,
			price: 2200,
			lunchPrice: null,
			servingSlots: [],
			priceNote: null,
			isAlcohol: false,
			isTaxIncluded: false,
			issues: ["name_unsure", "price_digits"],
			...part,
		},
		read,
	);

describe("読み取った行の確認", () => {
	it("名前を修正しても、価格の確認は残る。両方を修正すると終わる", () => {
		const named = editRow(row(), { name: "つくね（たれ）" });
		expect(named.issues).toEqual(["price_digits"]);
		expect(isWaiting(editRow(named, { price: 220 }))).toBe(false);
	});
	it("見出しの変更では、確認が済んだことにならない", () => {
		expect(editRow(row(), { section: "串" }).issues).toHaveLength(2);
	});
	it("確認した行は «確認が必要» の一覧に残る", () => {
		expect(confirmRow(row())).toMatchObject({ issues: [], isDoubted: true });
	});
	it("表の注意は、その項目を修正するか、確定すると終わる", () => {
		const notes = [{ field: "is_alcohol", code: "alcohol_guessed", before: "ハイボール" }] as const;
		const read = row({ issues: [] }, { notes });
		expect(read.isDoubted).toBe(true);
		expect(isWaiting(editRow(read, { price: 480 }))).toBe(true);
		expect(isWaiting(confirmRow(read))).toBe(false);
	});
});

describe("登録する料理", () => {
	it("見出しを読み取った順に 1 つずつにし、料理に結び付ける。見出しの無い料理はそのまま", () => {
		const rows = [row(), row({ id: "b", section: null }), row({ id: "c", section: " 焼き物 " })];
		expect(sectionsOf(rows)).toEqual(["焼き物"]);
		const items = toNewItems(rows, new Map([["焼き物", "s1"]]), false);
		expect(items.map((item) => [item.id, item.sectionId])).toEqual([
			["a", "s1"],
			["b", null],
			["c", "s1"],
		]);
	});
	it("税の区分と金額を、読み取ったまま渡す", () => {
		expect(toNewItems([row()], new Map(), false)[0]).toMatchObject({ priceAmount: 2200, priceIncludesTax: false });
	});
	it("公開するのは、料理の種類を店舗が確定した料理だけ", () => {
		const decided = { ...row({ id: "b" }), category: { id: "Q1", name: "焼き鳥" } };
		const published = (isPublishing: boolean) =>
			toNewItems([row(), decided], new Map(), isPublishing).map((item) => [item.dishCategoryId, item.isPublished]);
		expect(published(true)).toEqual([
			[null, false],
			["Q1", true],
		]);
		expect(published(false).map(([, isPublished]) => isPublished)).toEqual([false, false]);
	});
});
