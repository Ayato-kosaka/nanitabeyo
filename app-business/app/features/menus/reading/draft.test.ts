import { describe, expect, it } from "vitest";
import { confirmRow, editRow, isWaiting, lacksDinner, priceKeyOf, recordOf, toDraftRow, withSlots } from "./draft";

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
		expect(confirmRow({ ...row(), place: "check" })).toMatchObject({ issues: [], place: "check" });
	});
	it("表の注意は、その項目を修正するか、確定すると終わる", () => {
		const notes = [{ field: "is_alcohol", code: "alcohol_guessed", before: "ハイボール" }] as const;
		const read = row({ issues: [] }, { notes });
		expect(isWaiting(read)).toBe(true);
		expect(isWaiting(editRow(read, { price: 480 }))).toBe(true);
		expect(isWaiting(confirmRow(read))).toBe(false);
	});
});

describe("読み取り元に書かれていた項目", () => {
	it("写真・文章では、書かれていた項目だけを登録済みの料理と比べる", () => {
		expect(row({ section: null }).fields).toEqual(["name", "price"]);
		expect(row({ description: "塩", lunchPrice: 580, servingSlots: ["dinner"], priceNote: "1本" }).fields).toEqual(
			expect.arrayContaining(["section", "description", "lunch_price", "serving_slots", "price_note"]),
		);
	});
	it("読み取れなかった価格は、入力するまで «書かれていない» と区別する", () => {
		const missing = row({ price: null, issues: ["price_missing"] });
		expect(missing.unread).toEqual(["price"]);
		expect(editRow(missing, { price: 580 }).unread).toEqual([]);
	});
	it("時間帯をまとめて終日に戻すと、時間帯の指定を外した状態になる。1 行ずつの変更では、終日も指定とする", () => {
		const lunch = withSlots(row(), ["lunch"]);
		expect(lunch.fields).toContain("serving_slots");
		expect(withSlots(lunch, []).fields).not.toContain("serving_slots");
		expect(editRow(lunch, { servingSlots: [] }).fields).toContain("serving_slots");
	});
	it("料理名を変更すると、比べる料理が変わるため、選択した扱いを取り消す", () => {
		const chosen = { ...row(), choice: "update" as const };
		expect(editRow(chosen, { price: 220 }).choice).toBe("update");
		expect(editRow(chosen, { name: "ねぎま" }).choice).toBeNull();
	});
});

describe("ランチとディナーの価格", () => {
	const both = row({ price: 680, lunchPrice: 580 });
	it("時間帯を変更しても、読み取った価格を失わない。ランチのみの料理では、ランチの価格を登録する", () => {
		const lunch = withSlots(both, ["lunch"]);
		expect(priceKeyOf(lunch)).toBe("lunchPrice");
		expect(recordOf(lunch, null)).toMatchObject({ priceAmount: 580, lunchPriceAmount: null });
		expect(recordOf(withSlots(both, ["dinner"]), null)).toMatchObject({ priceAmount: 680, lunchPriceAmount: null });
		expect(recordOf(withSlots(lunch, []), null)).toMatchObject({ priceAmount: 680, lunchPriceAmount: 580 });
	});
	it("ランチの価格だけがある料理は、ディナーの価格を入力するまで登録できない", () => {
		expect(lacksDinner(row({ price: null, lunchPrice: 580 }))).toBe(true);
		expect(lacksDinner(row({ price: null, lunchPrice: 580, servingSlots: ["lunch"] }))).toBe(false);
	});
	it("ランチとディナーが同じ価格なら、ランチの価格を別に登録しない", () => {
		expect(recordOf(row({ price: 580, lunchPrice: 580 }), null).lunchPriceAmount).toBeNull();
	});
});
