import type { TaxToday } from "@shared/domain/menu";
import { describe, expect, it } from "vitest";
import { guestDishOf, priceRows, priceText, priceTexts } from "./guestView";
import { emptyDraft, type ItemDraft } from "./itemDraft";

const tax: TaxToday = { standard: 1000, food: 800 };
const t = ((key: string, vars?: { price?: string }) => (vars?.price ? `${vars.price}から` : key)) as Parameters<
	typeof priceText
>[1];
const text = (part: Partial<ItemDraft>) =>
	priceText(guestDishOf({ ...emptyDraft(null), name: "天丼", ...part }, { tax, item: null, language: "ja" }).price, t);

describe("お客様への表示の価格", () => {
	it("税抜で入力した価格は、税込で表示する", () => {
		expect(text({ priceAmount: 1000, priceIncludesTax: false })).toContain("1,100");
		expect(text({ priceAmount: 1000, priceIncludesTax: true })).toContain("1,000");
	});
	it("価格がなければ補足を、長い補足は «条件あり» を、どちらもなければ確認の案内を表示する", () => {
		expect(text({ priceNote: "時価" })).toBe("時価");
		expect(text({ priceNote: "2 名様から、前日までに要予約" })).toBe("previewConditions");
		expect(text({})).toBe("previewAskPrice");
	});
	it("メニュー全体の提供を停止している時間帯の価格を表示しない。表示されない料理では、登録した内容を示す", () => {
		const draft: ItemDraft = {
			...emptyDraft(null),
			name: "唐揚げ",
			priceAmount: 680,
			lunchPriceAmount: 580,
			hasLunchPrice: true,
		};
		const shown = (pausedSlots: readonly ("lunch" | "dinner")[], part: Partial<ItemDraft> = {}) =>
			priceText(guestDishOf({ ...draft, ...part }, { tax, item: null, language: "ja", pausedSlots }).price, t);
		expect(shown(["lunch"])).toContain("680");
		expect(shown(["lunch"])).not.toContain("580");
		expect(shown(["dinner"])).toContain("580");
		expect(shown(["dinner"])).not.toContain("680");
		expect(shown(["lunch"], { servingSlots: ["lunch"] })).toContain("580");
	});
	it("ランチの価格が異なる料理は両方を、ランチのみ・ディナーのみの料理はその時間帯の価格だけを表示する", () => {
		const ja = ((key: string, vars?: { price?: string }) => `${key}:${vars?.price ?? ""}`) as typeof t;
		const priceOf = (part: Partial<ItemDraft>) => {
			const draft = {
				...emptyDraft(null),
				name: "唐揚げ",
				priceAmount: 680,
				lunchPriceAmount: 580,
				hasLunchPrice: true,
				...part,
			};
			return guestDishOf(draft, { tax, item: null, language: "ja" }).price;
		};
		const texts = (part: Partial<ItemDraft>) => priceTexts(priceOf(part), ja);
		const rowsOf = (part: Partial<ItemDraft>) => priceRows(priceOf(part), ja);
		expect(texts({})).toEqual([
			expect.stringMatching(/^previewLunch:.*580/),
			expect.stringMatching(/^previewDinner:.*680/),
		]);
		expect(texts({ servingSlots: ["lunch"] })).toEqual([expect.stringContaining("580")]);
		expect(texts({ servingSlots: ["dinner"] })).toEqual([expect.stringContaining("680")]);
		// ディナーの価格を消した直後も、入力済みのランチの価格を表示する。入力していない価格は表示しない
		expect(texts({ priceAmount: null })).toEqual([expect.stringMatching(/^previewLunch:.*580/)]);
		// 税込の表示は、金額の行だけに付ける
		const isTaxed = (part: Partial<ItemDraft>) => rowsOf(part).map(({ hasAmount }) => hasAmount);
		expect(isTaxed({})).toEqual([true, true]);
		expect(isTaxed({ priceAmount: null })).toEqual([true]);
		expect(isTaxed({ priceAmount: null, priceNote: "時価" })).toEqual([true, false]);
		expect(isTaxed({ priceAmount: null, lunchPriceAmount: null, priceNote: "時価" })).toEqual([false]);
		// ランチだけに提供する料理では、ディナーの価格が無くても、入力した価格を表示する
		expect(texts({ priceAmount: null, servingSlots: ["lunch"] })).toEqual([expect.stringContaining("580")]);
	});
});
