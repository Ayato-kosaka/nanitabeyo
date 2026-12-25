import { breakAtWord } from "./balancedText";

describe("#2234 店舗名・料理名は、語の途中で改行しない", () => {
	it("1 行に収まらないときは、2 行の長さが近くなる空白で分ける", () => {
		expect(breakAtWord("炭火やきとり とり弥 渋谷店", 10)).toBe("炭火やきとり\nとり弥 渋谷店");
		expect(breakAtWord("鳥料理　有明 銀座七丁目店", 9)).toBe("鳥料理　有明\n銀座七丁目店");
	});

	it("1 行に収まる名称、分ける位置の無い名称、どう分けても収まらない名称は変えない", () => {
		expect(breakAtWord("炭火やきとり とり弥 渋谷店", 13)).toBe("炭火やきとり とり弥 渋谷店");
		expect(breakAtWord("炭火焼鳥専門店鳥弥渋谷道玄坂店", 10)).toBe("炭火焼鳥専門店鳥弥渋谷道玄坂店");
		expect(breakAtWord("炭火焼鳥専門店鳥弥渋谷 道玄坂店", 8)).toBe("炭火焼鳥専門店鳥弥渋谷 道玄坂店");
	});

	it("料理の説明は、読点の直後で分ける", () => {
		expect(breakAtWord("香ばしく焼けたタレと脂が、噛むたびじゅわっと染み出す", 16.9)).toBe(
			"香ばしく焼けたタレと脂が、\n噛むたびじゅわっと染み出す",
		);
	});

	it("案内の文は、句点の直後で分ける", () => {
		expect(breakAtWord("インターネットに接続されていません。接続を確認して、もう一度お試しください。", 21)).toBe(
			"インターネットに接続されていません。\n接続を確認して、もう一度お試しください。",
		);
		expect(breakAtWord("システムに問題が発生しています。しばらくしてから、もう一度お試しください。", 20)).toBe(
			"システムに問題が発生しています。\nしばらくしてから、\nもう一度お試しください。",
		);
	});

	it("改行を含む文は、空の行を作らず、行ごとに分ける", () => {
		expect(breakAtWord("店舗のページから予約すると、\nここに表示されます。", 14)).toBe(
			"店舗のページから予約すると、\nここに表示されます。",
		);
		expect(breakAtWord("炭火やきとり とり弥\n渋谷 道玄坂店", 7)).toBe("炭火やきとり\nとり弥\n渋谷 道玄坂店");
	});

	it("空白が無い料理名は、開き括弧の直前、その次に中黒の直後で分ける", () => {
		expect(breakAtWord("つくね（たれ・塩）", 7)).toBe("つくね\n（たれ・塩）");
		expect(breakAtWord("鶏もも肉の炭火焼き（塩）", 9)).toBe("鶏もも肉の炭火焼き\n（塩）");
		expect(breakAtWord("刺身盛り合わせ・5種", 8)).toBe("刺身盛り合わせ・\n5種");
		// 括弧の中の空白では分けない
		expect(breakAtWord("おにぎり（2 個）", 7)).toBe("おにぎり\n（2 個）");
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

	it("2 行に収まらない名称も、語の途中で改行しない", () => {
		const name = "炭火串焼と季節の釜めし・全国の日本酒と自然派ワイン とり弥 渋谷道玄坂上ヒルズテラス店";
		for (const maxEm of [10, 11.5, 12.5, 14]) {
			const lines = breakAtWord(name, maxEm).split("\n");
			expect(lines.length).toBeGreaterThan(2);
			expect(lines.join("").replaceAll(" ", "")).toBe(name.replaceAll(" ", ""));
			for (const word of ["季節", "釜めし", "日本酒", "ワイン", "とり弥", "ヒルズテラス店"]) {
				expect(lines.some((line) => line.includes(word))).toBe(true);
			}
		}
	});

	it("表示する行の上限を超える名称は変えない", () => {
		expect(breakAtWord("炭火焼鳥 とり弥 渋谷道玄坂店", 7, 0, 2)).toBe("炭火焼鳥 とり弥 渋谷道玄坂店");
		expect(breakAtWord("炭火焼鳥 とり弥 渋谷道玄坂店", 7, 0, 3)).toBe("炭火焼鳥\nとり弥\n渋谷道玄坂店");
	});

	it("日本語を含まない名称は、OS の改行に任せる", () => {
		expect(breakAtWord("Yakitori & Natural Wine TORI NO SU Shibuya", 12)).toBe(
			"Yakitori & Natural Wine TORI NO SU Shibuya",
		);
	});
});
