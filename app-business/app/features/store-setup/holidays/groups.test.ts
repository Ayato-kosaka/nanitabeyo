import { describe, expect, it } from "vitest";
import type { CalendarEntry } from "@shared/contracts/stores";
import { groupEntries, rangeText } from "./groups";

const entry = (serviceDate: string, patch: Partial<CalendarEntry> = {}): CalendarEntry => ({
	id: `${serviceDate}-${patch.startMinute ?? 0}`,
	seriesId: null,
	serviceDate,
	kind: "closed",
	startMinute: null,
	endMinute: null,
	seatTypeId: null,
	note: null,
	publicNote: null,
	...patch,
});

describe("休みの一覧", () => {
	it("まとめて入れた年末年始は 1 行になり、早い順に並ぶ", () => {
		const days = ["2027-01-01", "2026-12-31", "2027-01-02"].map((date) => entry(date, { seriesId: "new-year" }));
		const groups = groupEntries([...days, entry("2026-12-25")]);
		expect(groups.map((group) => group.dates)).toEqual([["2026-12-25"], ["2026-12-31", "2027-01-01", "2027-01-02"]]);
		expect(rangeText(groups[1]!.dates)).toBe("12/31（木）〜1/2（土）");
	});
	it("昼と夜に分かれた特別営業は、1 つの日として見せる", () => {
		const [group] = groupEntries([
			entry("2026-12-25", { kind: "special_hours", startMinute: 690, endMinute: 870 }),
			entry("2026-12-25", { kind: "special_hours", startMinute: 1020, endMinute: 1500 }),
		]);
		expect(group!.times).toEqual(["11:30〜14:30", "17:00〜翌 1:00"]);
		expect(group!.entries).toHaveLength(2);
	});
	it("飛び飛びの日は、日数を添える", () => {
		expect(rangeText(["2026-12-07", "2026-12-14"])).toBe("12/7（月）〜12/14（月） の 2日");
	});
});
