import { describe, expect, it } from "vitest";
import { wholeNumberOf } from "./wholeNumber";

describe("整数の欄に入力した文字", () => {
	it("コンマや単位を除いて読み取る。空欄は値なしとする", () => {
		expect(wholeNumberOf("1,480円")).toEqual({ text: "1480", value: 1480, hasDecimals: false });
		expect(wholeNumberOf("")).toEqual({ text: "", value: null, hasDecimals: false });
		expect(wholeNumberOf("123456789")).toEqual({ text: "1234567", value: 1_234_567, hasDecimals: false });
	});
	it("12.5 を 125 と読み取らない。小数点以下を除いた値とし、入力した文字は欄に残す", () => {
		expect(wholeNumberOf("12.5")).toEqual({ text: "12.5", value: 12, hasDecimals: true });
		expect(wholeNumberOf("12。5")).toEqual({ text: "12.5", value: 12, hasDecimals: true });
		expect(wholeNumberOf("12.")).toEqual({ text: "12.", value: 12, hasDecimals: true });
		expect(wholeNumberOf(".5")).toEqual({ text: ".5", value: null, hasDecimals: true });
	});
	it("小数点を消すと、整数の入力に戻る", () => {
		expect(wholeNumberOf("12")).toEqual({ text: "12", value: 12, hasDecimals: false });
	});
});
