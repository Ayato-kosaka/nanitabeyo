import { describe, expect, it } from "vitest";
import { wholeNumberOf } from "./wholeNumber";

describe("整数の欄に入力した文字", () => {
	it("コンマや単位を除いて読み取る。空欄は値なしとする", () => {
		expect(wholeNumberOf("1,480円")).toEqual({ text: "1480", value: 1480, problem: null });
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
		["12345678", "tooLarge"],
	] as const)("%s は、値を推測せず、入力した文字をそのまま残す", (text, problem) => {
		expect(wholeNumberOf(text)).toEqual({ text, value: null, problem });
	});
	it("割合などの上限を指定した欄では、上限に置き換えない", () => {
		expect(wholeNumberOf("100", 100)).toEqual({ text: "100", value: 100, problem: null });
		expect(wholeNumberOf("150", 100)).toEqual({ text: "150", value: null, problem: "tooLarge" });
	});
});
