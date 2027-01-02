import { describe, expect, it } from "vitest";
import { wholeNumberOf } from "./wholeNumber";

describe("整数の欄に入力した文字", () => {
	it("桁区切りのコンマ・空白・円・¥ だけを除いて読み取る。空欄は値なしとする", () => {
		for (const text of ["1480", "1,480円", "¥1,480", "1 480 円"])
			expect(wholeNumberOf(text)).toEqual({ text: "1480", value: 1480, problem: null });
		expect(wholeNumberOf("")).toEqual({ text: "", value: null, problem: null });
		expect(wholeNumberOf("9,999,999")).toEqual({ text: "9999999", value: 9_999_999, problem: null });
	});
	it.each([
		["12.5", "decimal"],
		["12。5", "decimal"],
		["12.", "decimal"],
		[".5", "decimal"],
		["1,480.5", "decimal"],
		["-", "format"],
		["-5", "format"],
		["−5", "format"],
		["500〜800", "format"],
		["12、5", "format"],
		["580税込", "format"],
		["約580円", "format"],
		["10%", "format"],
		["12345678", "tooLarge"],
	] as const)("%s は、値を推測せず、入力した文字をそのまま残す", (text, problem) => {
		expect(wholeNumberOf(text)).toEqual({ text, value: null, problem });
	});
	it("割合の欄では % を除いて読み取り、上限を超える値を上限に置き換えない", () => {
		expect(wholeNumberOf("100%", 100, "rate")).toEqual({ text: "100", value: 100, problem: null });
		expect(wholeNumberOf("150", 100, "rate")).toEqual({ text: "150", value: null, problem: "tooLarge" });
		expect(wholeNumberOf("10円", 100, "rate")).toEqual({ text: "10円", value: null, problem: "format" });
	});
});
