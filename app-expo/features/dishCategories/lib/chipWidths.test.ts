import { chipWidths } from "./chipWidths";

const FONT_SIZE = 13;
const INSET = 4;
/** 絞り込みの行の幅。カードの左右の余白 24 を除いた幅の 76%（通常）と 94%（上限）から、チップの間 8 を 2 つ引く */
const rowsOf = (screen: number): [number, number] => [(screen - 48) * 0.76 - 16, (screen - 48) * 0.94 - 16];
const widthsAt = (screen: number, labels: string[]) => chipWidths(labels, rowsOf(screen), FONT_SIZE, INSET);
const sumOf = (widths: number[]) => widths.reduce((sum, width) => sum + width, 0);

describe("絞り込みのチップの幅", () => {
	/*
	 * 右の数値は、Chromium で測った 13px・太字 800 の 1 語の幅（小数点以下は切り上げ）。
	 * チップの内側の幅がこれを下回ると、語の途中で改行される。
	 */
	it.each([
		["en-US", ["Reasonable", "🐢Leisurely", "🍖Meat"], [76, 60, 33]],
		["en-US", ["Reasonable", "🐢Leisurely", "🍜Noodles"], [76, 60, 54]],
		["fr-FR", ["Économique", "🐢Tranquille", "🍜Nouilles"], [81, 65, 53]],
		["es-ES", ["Un poco especial", "🐇Rápido", "🥬Saludable"], [55, 45, 64]],
	])("%s の幅 360 で、語の途中で改行しない: %j", (_, labels, words) => {
		const widths = widthsAt(360, labels);
		widths.forEach((width, index) => expect(width - INSET).toBeGreaterThanOrEqual(words[index]!));
		expect(sumOf(widths)).toBeLessThanOrEqual(rowsOf(360)[1] + 0.01);
	});

	it("絵文字だけの行ができない幅を優先する", () => {
		// 絵文字 18 と「Meat」33
		expect(widthsAt(360, ["Reasonable", "🐢Leisurely", "🍖Meat"])[2]! - INSET).toBeGreaterThanOrEqual(51);
	});

	it("どの語も収まる場合は、通常の幅を等分する（日本語は、文節で改行できる）", () => {
		for (const labels of [
			["お手頃に", "🐢ゆっくり過ごす", "🍖お肉系"],
			["Save money", "🐇Quick", "🍚Rice"],
		]) {
			const widths = widthsAt(390, labels);
			for (const width of widths) expect(width).toBeCloseTo(rowsOf(390)[0] / 3);
		}
	});

	it("上限の幅でも収まらない場合は、行からはみ出さない", () => {
		expect(sumOf(chipWidths(["Reasonable", "Leisurely", "Seafood"], [150, 180], FONT_SIZE, INSET))).toBeCloseTo(180);
	});
});
