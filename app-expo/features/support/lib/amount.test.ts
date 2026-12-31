import { amountDigits, breakDownSupport, checkSupportAmount } from "./amount";

// 額と率は見本の値。実際の値は API の応答で決まる
const TERMS = { currency: "JPY", minMinor: 1200, chargeLimitMinor: 1_000_000, creatorRateBp: 6000, feeRateBp: 500 };

describe("応援額の入力", () => {
	it.each([
		["1000", "1000"],
		["1,234円", "1234"],
		["１２３４", "1234"],
		["0500", "500"],
		["0", "0"],
		["-1000", "1000"],
		["1000.5", "10005"],
		["abc", ""],
		["", ""],
	])("%p は %p として読む", (text, digits) => {
		expect(amountDigits(text)).toBe(digits);
	});

	it("長い入力も、整数として計算できる桁数に収める", () => {
		expect(Number.isSafeInteger(Number(amountDigits("9".repeat(40))))).toBe(true);
	});

	it.each([
		[0, "too_small"],
		[1199, "too_small"],
		[1200, null],
		[1201, null],
		[952_380, null],
		[952_381, "too_large"],
	])("%i は %p", (amountMinor, problem) => {
		expect(checkSupportAmount(amountMinor, TERMS)).toBe(problem);
	});
});

describe("内訳", () => {
	it.each([
		[1200, 720, 480, 60, 1260],
		[6000, 3600, 2400, 300, 6300],
		// 報酬は切り捨て、決済と分配の費用は切り上げ
		[1201, 720, 481, 61, 1262],
		[1234, 740, 494, 62, 1296],
	])("応援額 %i", (amountMinor, creatorsMinor, operatorMinor, feeMinor, chargeMinor) => {
		expect(breakDownSupport(amountMinor, TERMS)).toEqual({ creatorsMinor, operatorMinor, feeMinor, chargeMinor });
	});

	it("報酬と運営の合計は、必ず応援額になる", () => {
		for (let amountMinor = 1200; amountMinor < 1400; amountMinor++) {
			const { creatorsMinor, operatorMinor, feeMinor, chargeMinor } = breakDownSupport(amountMinor, TERMS);
			expect(creatorsMinor + operatorMinor).toBe(amountMinor);
			expect(amountMinor + feeMinor).toBe(chargeMinor);
		}
	});
});
