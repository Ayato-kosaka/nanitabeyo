import { breakAtWord } from "./balancedText";

describe("#2234 店舗名・料理名は、語の途中で改行しない", () => {
	it("1 行に収まらないときは、2 行の長さが近くなる空白で分ける", () => {
		expect(breakAtWord("炭火やきとり とり弥 渋谷店", 10)).toBe("炭火やきとり\nとり弥 渋谷店");
		expect(breakAtWord("鳥料理　有明 銀座七丁目店", 9)).toBe("鳥料理　有明\n銀座七丁目店");
	});

	it("1 行に収まる名称、分ける位置の無い名称、2 行に収まらない名称は変えない", () => {
		expect(breakAtWord("炭火やきとり とり弥 渋谷店", 13)).toBe("炭火やきとり とり弥 渋谷店");
		expect(breakAtWord("炭火焼鳥専門店鳥弥渋谷道玄坂店", 10)).toBe("炭火焼鳥専門店鳥弥渋谷道玄坂店");
		expect(breakAtWord("炭火焼鳥専門店鳥弥渋谷 道玄坂店", 8)).toBe("炭火焼鳥専門店鳥弥渋谷 道玄坂店");
	});

	it("料理の説明は、読点の直後で分ける", () => {
		expect(breakAtWord("香ばしく焼けたタレと脂が、噛むたびじゅわっと染み出す", 16.9)).toBe(
			"香ばしく焼けたタレと脂が、\n噛むたびじゅわっと染み出す",
		);
	});

	it("空白が無い料理名は、開き括弧の直前、その次に中黒の直後で分ける", () => {
		expect(breakAtWord("つくね（たれ・塩）", 7)).toBe("つくね\n（たれ・塩）");
		expect(breakAtWord("鶏もも肉の炭火焼き（塩）", 9)).toBe("鶏もも肉の炭火焼き\n（塩）");
		expect(breakAtWord("刺身盛り合わせ・5種", 8)).toBe("刺身盛り合わせ・\n5種");
		// 括弧で分けても収まらないときだけ、中黒で分ける
		expect(breakAtWord("焼き鳥（もも・かわ・つくね）", 9)).toBe("焼き鳥（もも・\nかわ・つくね）");
	});

	it("区切りの文字が無い料理名は、助詞の直後、その次にひらがなとの境目で分ける", () => {
		expect(breakAtWord("半熟卵のポテトサラダ", 7)).toBe("半熟卵の\nポテトサラダ");
		expect(breakAtWord("旬の串焼きと鶏白湯鍋のコース", 10)).toBe("旬の串焼きと\n鶏白湯鍋のコース");
		expect(breakAtWord("炙りしめ鯖棒寿司", 5)).toBe("炙りしめ\n鯖棒寿司");
		expect(breakAtWord("刺身盛り合わせ特選", 8)).toBe("刺身盛り合わせ\n特選");
		expect(breakAtWord("特製焼き鳥丼", 4)).toBe("特製焼き鳥丼");
	});

	it("日本語を含まない名称は、OS の改行に任せる", () => {
		expect(breakAtWord("Yakitori & Natural Wine TORI NO SU Shibuya", 12)).toBe(
			"Yakitori & Natural Wine TORI NO SU Shibuya",
		);
	});
});
