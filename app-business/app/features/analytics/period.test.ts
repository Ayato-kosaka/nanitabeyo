import { spanBefore } from "@shared/domain/analytics";
import { describe, expect, it } from "vitest";
import { bucketsOf, presetOf, presetSpan, spanFrom } from "./period";

const TODAY = "2026-12-24";
const params = (from: string, to: string) => new URLSearchParams({ from, to });

describe("分析の期間", () => {
	it("どの期間も昨日で終わり、週の期間は前の期間と曜日がそろう", () => {
		const span = presetSpan("weeks4", TODAY);
		expect(span).toEqual({ from: "2026-11-26", to: "2026-12-23" });
		expect(spanBefore(span)).toEqual({ from: "2026-10-29", to: "2026-11-25" });
		expect(presetSpan("weeks13", TODAY)).toEqual({ from: "2026-09-24", to: "2026-12-23" });
	});
	it("先月は暦の 1 か月。1 月に開くと前の年の 12 月になる", () => {
		expect(presetSpan("lastMonth", TODAY)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
		expect(presetSpan("lastMonth", "2027-01-01")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
	});
	it("使えない URL の期間は、直近 4 週間として開く", () => {
		const usual = presetSpan("weeks4", TODAY);
		expect(spanFrom(params("2026-12-01", "2026-12-10"), TODAY)).toEqual({ from: "2026-12-01", to: "2026-12-10" });
		for (const [from, to] of [
			["2026-12-10", "2026-12-01"],
			["2026-12-01", TODAY],
			["2024-01-01", "2026-12-01"],
			["12/1", "12/10"],
		] as const) {
			expect(spanFrom(params(from, to), TODAY)).toEqual(usual);
		}
		expect(presetOf(usual, TODAY)).toBe("weeks4");
		expect(presetOf({ from: "2026-12-01", to: "2026-12-10" }, TODAY)).toBeNull();
	});
	it("長い期間は 7 日・28 日ごとにまとめ、端数は古い側に寄せる。合計は変わらない", () => {
		const days = (count: number) => Array.from({ length: count }, (_, index) => ({ date: `d${index}`, value: 1 }));
		expect(bucketsOf(days(28))).toHaveLength(28);
		const weekly = bucketsOf(days(93));
		expect(weekly).toHaveLength(14);
		expect(weekly[0]).toEqual({ from: "d0", to: "d1", values: 2 });
		expect(bucketsOf(days(364))).toHaveLength(13);
		expect(weekly.reduce((total, bucket) => total + bucket.values, 0)).toBe(93);
		expect(bucketsOf([])).toEqual([]);
	});
});
