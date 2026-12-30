import { expect, it } from "vitest";
import { fillPrice, parsePricing, priceText, PRICING_KEYS } from "./pricing";

/** 実際の料金ではない、試験用の値 */
const EXAMPLE = Object.fromEntries(PRICING_KEYS.map((key, index) => [key, 11 + index]));

it("設定が無い場合は null、正しい設定では値を返す", () => {
	expect(parsePricing(null)).toBeNull();
	expect(parsePricing(JSON.stringify(EXAMPLE))).toEqual(EXAMPLE);
});

it.each([
	["JSON ではない", "base"],
	["項目が足りない", JSON.stringify({ ...EXAMPLE, base: undefined })],
	["知らない項目がある", JSON.stringify({ ...EXAMPLE, extra: 1 })],
	["数値ではない", JSON.stringify({ ...EXAMPLE, base: "11" })],
	["0", JSON.stringify({ ...EXAMPLE, supportMonthly: 0 })],
	["サイトコントローラーありの方が安い", JSON.stringify({ ...EXAMPLE, baseWithSite: 1 })],
])("誤った設定では、ビルドを止める: %s", (_, text) => {
	expect(() => parsePricing(text)).toThrow();
});

it("文の中の名前を、桁区切りの数値に置き換える", () => {
	const price = priceText({ ...EXAMPLE, base: 12340 } as Parameters<typeof priceText>[0]);
	expect(fillPrice("月額{base}円（税込{baseTaxIncluded}円）", price)).toBe("月額12,340円（税込13,574円）");
});
