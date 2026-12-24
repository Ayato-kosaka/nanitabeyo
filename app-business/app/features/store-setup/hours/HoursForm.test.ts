import { describe, expect, it } from "vitest";
import { weekSummary } from "./HoursForm";

describe("営業時間の要約", () => {
	it("同じ時間の曜日を 1 行にまとめ、月曜から並べる。休業日は時間を持たない", () => {
		const night = { openMinute: 1020, closeMinute: 1500 };
		const lunch = { openMinute: 690, closeMinute: 870 };
		expect(weekSummary([[night], [], [lunch, night], [lunch, night], [lunch, night], [night], [night]])).toEqual([
			{ days: "月", slots: [] },
			{ days: "火・水・木", slots: ["11:30〜14:30", "17:00〜翌 1:00"] },
			{ days: "金・土・日", slots: ["17:00〜翌 1:00"] },
		]);
	});
});
