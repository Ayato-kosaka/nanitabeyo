import { describe, expect, it } from "vitest";
import { confirmRow, editRow, isWaiting, sectionsOf, toDraftRow, toNewItems } from "./draft";

const row = (part: Partial<Parameters<typeof toDraftRow>[0]> = {}) =>
	toDraftRow({
		id: "a",
		page: 0,
		section: "焼き物",
		name: "つくね",
		description: null,
		price: 2200,
		priceNote: null,
		isAlcohol: false,
		isTaxIncluded: false,
		issues: ["name_unsure", "price_digits"],
		...part,
	});

describe("読み取った行の確認", () => {
	it("名前を修正しても、価格の確認は残る。両方を修正すると終わる", () => {
		const named = editRow(row(), { name: "つくね（たれ）" });
		expect(named.issues).toEqual(["price_digits"]);
		expect(isWaiting(editRow(named, { price: 220 }))).toBe(false);
	});
	it("カテゴリの変更では、確認が済んだことにならない", () => {
		expect(editRow(row(), { section: "串" }).issues).toHaveLength(2);
	});
	it("確認した行は «確認が必要» の一覧に残る", () => {
		expect(confirmRow(row())).toMatchObject({ issues: [], isDoubted: true });
	});
});

describe("登録する品目", () => {
	it("見出しを出てきた順に 1 つずつにし、品目に結び付ける。見出しの無い品目はそのまま", () => {
		const rows = [row(), row({ id: "b", section: null }), row({ id: "c", section: " 焼き物 " })];
		expect(sectionsOf(rows)).toEqual(["焼き物"]);
		expect(toNewItems(rows, new Map([["焼き物", "s1"]])).map((item) => [item.id, item.sectionId])).toEqual([
			["a", "s1"],
			["b", null],
			["c", "s1"],
		]);
	});
	it("税の区分と金額を、読み取ったまま渡す", () => {
		expect(toNewItems([row()], new Map())[0]).toMatchObject({ priceAmount: 2200, priceIncludesTax: false });
	});
});
