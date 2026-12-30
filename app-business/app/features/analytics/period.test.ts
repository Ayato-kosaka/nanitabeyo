import { MAX_ANALYTICS_DAYS } from "@shared/contracts/analytics";
import { daysIn } from "@shared/domain/analytics";
import { addDays, dayOfWeek } from "@shared/domain/serviceDate";
import { describe, expect, it } from "vitest";
import { compareFor, defaultUnit, groupDays, periodFrom, presetSpan } from "./period";
import { heatLevel, heatStep, ticksOf } from "./scale";

const TODAY = "2026-12-24";
const open = (query: string) => periodFrom(new URLSearchParams(query), TODAY);

describe("分析の期間", () => {
	it("どの期間も昨日で終わり、直近の期間は同じ曜日で始まる", () => {
		expect(presetSpan("weeks4", TODAY)).toEqual({ from: "2026-11-26", to: "2026-12-23" });
		expect(presetSpan("weeks13", TODAY)).toEqual({ from: "2026-09-24", to: "2026-12-23" });
		for (const preset of ["weeks4", "weeks13"] as const) {
			expect(dayOfWeek(presetSpan(preset, TODAY)!.from)).toBe(dayOfWeek(TODAY));
		}
		expect(presetSpan("last_month", TODAY)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
		expect(presetSpan("this_month", TODAY)).toEqual({ from: "2026-12-01", to: "2026-12-23" });
	});

	it("月の初日は、今月の実績がまだ 1 日も無い", () => {
		expect(presetSpan("this_month", "2026-12-01")).toBeNull();
		expect(periodFrom(new URLSearchParams("range=this_month"), "2026-12-01").preset).toBe("weeks4");
		expect(presetSpan("last_month", "2027-01-01")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
	});

	it("名前で保存した期間は、翌日に開くと 1 日進む", () => {
		const params = new URLSearchParams("range=weeks13");
		expect(periodFrom(params, addDays(TODAY, 1))).toEqual({ from: "2026-09-25", to: TODAY, preset: "weeks13" });
	});

	it("使えない期間の URL は、直近 4 週間として開く", () => {
		const usual = { from: "2026-11-26", to: "2026-12-23", preset: "weeks4" };
		for (const query of [
			"",
			"from=2026-12-01",
			"from=2026-12-10&to=2026-12-01",
			`from=2026-12-01&to=${TODAY}`,
			"from=2025-01-01&to=2026-12-01",
			"range=yesterday",
		]) {
			expect(open(query)).toEqual(usual);
		}
		expect(open("from=2026-12-01&to=2026-12-10")).toEqual({ from: "2026-12-01", to: "2026-12-10", preset: null });
		const longest = addDays("2026-12-23", 1 - MAX_ANALYTICS_DAYS);
		expect(daysIn(open(`from=${longest}&to=2026-12-23`))).toBe(MAX_ANALYTICS_DAYS);
	});

	it("月を選んだときの前期間は、前の月になる", () => {
		expect(compareFor("previous", "last_month")).toBe("previous_month");
		expect(compareFor("previous", "weeks4")).toBe("previous");
		expect(compareFor("last_year", "last_month")).toBe("last_year");
		expect(compareFor("none", "this_month")).toBe("none");
	});
});

describe("グラフの区切り", () => {
	const days = (count: number) =>
		Array.from({ length: count }, (_, index) => ({ date: addDays("2026-11-26", index), value: 1 }));

	it("週は末尾から 7 日ごとにまとめ、端数を古い側に寄せる。日数は減らない", () => {
		expect(groupDays(days(30), "week").map((group) => group.length)).toEqual([2, 7, 7, 7, 7]);
		expect(groupDays(days(30), "day")).toHaveLength(30);
	});

	it("月は暦の月でまとめる", () => {
		expect(groupDays(days(40), "month").map((group) => [group[0]!.date, group.length])).toEqual([
			["2026-11-26", 5],
			["2026-12-01", 31],
			["2027-01-01", 4],
		]);
	});

	it("率と少数件の指標、長い期間は、週から始める", () => {
		expect(defaultUnit(28, false)).toBe("day");
		expect(defaultUnit(28, true)).toBe("week");
		expect(defaultUnit(7, true)).toBe("day");
		expect(defaultUnit(91, false)).toBe("week");
	});
});

describe("目盛り", () => {
	it("0 から始まり、最大の値を含み、件数は整数で刻む", () => {
		for (const max of [1, 2, 3, 7, 41, 56, 224, 999, 1_284_500]) {
			const ticks = ticksOf(max, true);
			expect(ticks[0]).toBe(0);
			// 最大の棒と、その上に書く値が、いちばん上の目盛線に重ならない
			expect(max / ticks.at(-1)!).toBeLessThanOrEqual(0.9);
			expect(ticks.every(Number.isInteger)).toBe(true);
			expect(ticks.length).toBeLessThanOrEqual(6);
		}
		expect(ticksOf(56, true)).toEqual([0, 15, 30, 45, 60, 75]);
		expect(ticksOf(98, false).at(-1)).toBe(100);
	});

	it("濃淡は 0 と 5 段階。最大の値が、いちばん濃くなる", () => {
		const step = heatStep(47);
		expect(heatLevel(0, step)).toBe(0);
		expect(heatLevel(0.4, step)).toBe(1);
		expect(heatLevel(47, step)).toBe(5);
	});
});
