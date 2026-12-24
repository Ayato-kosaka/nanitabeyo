import { demoLedger } from "../../../offline/demo/seed";
import { mergeWindows } from "../../../offline";
import { describe, expect, it } from "vitest";
import { availabilityGrid, seatTypesInUse } from "./grid";

const nowMs = Date.parse("2026-12-24T02:00:00Z");
const state = demoLedger("standard", { serviceDate: "2026-12-24", nowMs });

describe("時間帯ごとの空席", () => {
	it("席種ごとに残りの卓数を出し、過ぎた時刻は出さない", () => {
		const grid = availabilityGrid(state, { nowMs, partySize: 2 });
		expect(grid.columns).toHaveLength(seatTypesInUse(state).length + 1);
		expect(grid.rows.length).toBeGreaterThan(5);
		expect(grid.rows.every((row) => row.cells.length === grid.columns.length)).toBe(true);
		const late = availabilityGrid(state, { nowMs: nowMs + 8 * 3_600_000, partySize: 2 });
		expect(late.rows.length).toBeLessThan(grid.rows.length);
	});

	it("席種を限定して停止すると、その列のその時間だけが停止になる", () => {
		const [type] = seatTypesInUse(state);
		const stopped = {
			...state,
			overrides: [{ kind: "web_stop" as const, startMinute: 18 * 60, endMinute: 19 * 60, seatTypeId: type!.id }],
		};
		const grid = availabilityGrid(stopped, { nowMs, partySize: 2 });
		for (const row of grid.rows) {
			const isInside = row.minute >= 18 * 60 && row.minute < 19 * 60;
			expect(row.cells[1]!.isWebStopped).toBe(isInside);
			expect(row.cells[0]!.isWebStopped).toBe(false);
			expect(row.webReason).not.toBe("web_closed");
		}
	});
});

it("ネットの締切を過ぎた時刻も、店舗で受けられる席の数を出す", () => {
	const strict = { ...state, settings: { ...state.settings, webLeadMinutes: 24 * 60 } };
	const { rows } = availabilityGrid(strict, { nowMs, partySize: 2 });
	expect(rows.every((row) => row.webReason === "too_late")).toBe(true);
	expect(rows.some((row) => row.cells[0]!.remaining > 0)).toBe(true);
});

describe("停止する時間帯の統合", () => {
	it("重なる時間と、続いている時間を 1 つにする", () => {
		expect(
			mergeWindows([
				{ startMinute: 1140, endMinute: 1200 },
				{ startMinute: 660, endMinute: 720 },
				{ startMinute: 1080, endMinute: 1140 },
			]),
		).toEqual([
			{ startMinute: 660, endMinute: 720 },
			{ startMinute: 1080, endMinute: 1200 },
		]);
	});
	it("終日の停止は、ほかの時間を含む", () => {
		expect(
			mergeWindows([
				{ startMinute: 660, endMinute: 720 },
				{ startMinute: null, endMinute: null },
			]),
		).toEqual([{ startMinute: null, endMinute: null }]);
	});
});
