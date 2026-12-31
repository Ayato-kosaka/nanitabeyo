import { SMALL_DETENT_HEIGHT, computeHeaderOverflow, computeSmallDetent } from "./savedRestaurantsSheetDetents";

/**
 * #1074 SavedRestaurantsSheet の small detent はウィンドウ高さから算出する。
 *
 * PR #1118 以前はモジュール評価時の固定値だったため、縦横回転や web のリサイズで
 * ウィンドウ高さが変わっても detent（TrueSheet へ渡す 0〜1 の割合）が追従しなかった。
 * `computeSmallDetent` がウィンドウ高さに応じて値を変え、かつ 0〜0.5 の範囲を
 * 逸脱しないことを固定する。
 */
describe("#1074 computeSmallDetent", () => {
	it("縦長（844）と横長（390）でウィンドウ高さに追従して戻り値が変わる", () => {
		const portrait = computeSmallDetent(844);
		const landscape = computeSmallDetent(390);
		expect(portrait).not.toBe(landscape);
	});

	it("縦長（844）は SMALL_DETENT_HEIGHT / 844 を返す", () => {
		expect(computeSmallDetent(844)).toBe(SMALL_DETENT_HEIGHT / 844);
	});

	it("横長（390）は SMALL_DETENT_HEIGHT / 390 を返す", () => {
		expect(computeSmallDetent(390)).toBe(SMALL_DETENT_HEIGHT / 390);
	});

	it("非常に小さい高さでも clamp 上限の 0.5 を超えない", () => {
		expect(computeSmallDetent(200)).toBe(0.5);
	});

	it("0 は clamp 上限の 0.5 を返す（ゼロ除算にしない）", () => {
		expect(computeSmallDetent(0)).toBe(0.5);
	});

	it("負数は 0.5 を返す", () => {
		expect(computeSmallDetent(-100)).toBe(0.5);
	});

	it("NaN は 0.5 を返す（NaN を返さない）", () => {
		expect(computeSmallDetent(NaN)).toBe(0.5);
	});

	it("Infinity は 0.5 を返す（Infinity を返さない）", () => {
		expect(computeSmallDetent(Infinity)).toBe(0.5);
	});

	it("戻り値は常に (0, 0.5] の範囲に収まる（TrueSheet の detent は 0〜1 の割合のため）", () => {
		const heights = [0, -100, NaN, Infinity, 1, 100, 200, 390, 844, 1024, 2000];
		for (const height of heights) {
			const detent = computeSmallDetent(height);
			expect(detent).toBeGreaterThan(0);
			expect(detent).toBeLessThanOrEqual(0.5);
		}
	});
});

/*
#2369 シートの高さは、見出し 1 行と説明 2 行（日本語）に合わせた固定の値である。
見出しをつまみの下へ送った場合と、説明が 3 行になる言語では、増えた分だけ店舗のカードが下に隠れる。
*/
describe("#2369 見出しの部分が高くなる言語では、同じ分だけシートを高くする", () => {
	it("日本語（つまみに重ならず、説明が 2 行）では、高さを変えない", () => {
		expect(computeHeaderOverflow(0, 34)).toBe(0);
		expect(computeSmallDetent(844, computeHeaderOverflow(0, 34))).toBe(computeSmallDetent(844));
	});

	it("端末の画素への丸めで 2 行の高さが 34 をわずかに超えても、高さを変えない", () => {
		expect(computeHeaderOverflow(0, 34.29)).toBe(0);
	});

	it("説明が 1 行の場合に、シートを低くしない", () => {
		expect(computeHeaderOverflow(0, 17)).toBe(0);
	});

	it("見出しを 8 下げ、説明が 3 行になるスペイン語とフランス語では、25 高くする", () => {
		expect(computeHeaderOverflow(8, 51)).toBe(25);
		expect(computeSmallDetent(844, 25)).toBe((SMALL_DETENT_HEIGHT + 25) / 844);
	});

	it("高くした場合も、上限の 0.5 を超えない", () => {
		expect(computeSmallDetent(390, 200)).toBe(0.5);
	});
});
