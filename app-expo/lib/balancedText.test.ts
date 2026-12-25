import { breakAtSpace } from "./balancedText";

describe("#2234 店舗名・料理名は、語の途中で改行しない", () => {
	it("1 行に収まらないときは、2 行の長さが近くなる空白で分ける", () => {
		expect(breakAtSpace("炭火やきとり とり弥 渋谷店", 10)).toBe("炭火やきとり\nとり弥 渋谷店");
		expect(breakAtSpace("鳥料理　有明 銀座七丁目店", 9)).toBe("鳥料理　有明\n銀座七丁目店");
	});

	it("1 行に収まる名称、空白の無い名称、2 行に収まらない名称は変えない", () => {
		expect(breakAtSpace("炭火やきとり とり弥 渋谷店", 13)).toBe("炭火やきとり とり弥 渋谷店");
		expect(breakAtSpace("炭火焼鳥専門店鳥弥渋谷道玄坂店", 10)).toBe("炭火焼鳥専門店鳥弥渋谷道玄坂店");
		expect(breakAtSpace("炭火焼鳥専門店鳥弥渋谷 道玄坂店", 8)).toBe("炭火焼鳥専門店鳥弥渋谷 道玄坂店");
	});

	it("日本語を含まない名称は、OS の改行に任せる", () => {
		expect(breakAtSpace("Yakitori & Natural Wine TORI NO SU Shibuya", 12)).toBe(
			"Yakitori & Natural Wine TORI NO SU Shibuya",
		);
	});
});
