import { describe, expect, it } from "vitest";
import { parseAmount, toAmountText } from "./money";

describe("金額の欄", () => {
	it("全角・カンマ・単位が混ざっても読む", () => {
		for (const text of ["12000", "１２０００", "12,000", " ¥12,000 ", "12,000円"]) {
			expect(parseAmount(text, "JPY")).toBe(12_000);
		}
		expect(parseAmount("12.50", "USD")).toBe(1_250);
	});
	it("空は «まだ入れていない»、字は «読めない»", () => {
		expect(parseAmount("", "JPY")).toBeNull();
		for (const text of ["一万", "-500", "1.2.3"]) expect(parseAmount(text, "JPY")).toBeUndefined();
	});
	it("欄に戻すときは、その通貨の桁で出す", () => {
		expect(toAmountText(12_000, "JPY")).toBe("12,000");
		expect(toAmountText(1_250, "USD")).toBe("12.50");
		expect(toAmountText(null, "JPY")).toBe("");
	});
});
