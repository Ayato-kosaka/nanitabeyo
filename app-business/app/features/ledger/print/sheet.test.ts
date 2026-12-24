import { tableIdsOf } from "@shared/domain/ledger/select";
import { describe, expect, it } from "vitest";
import { demoLedger } from "../../../offline/demo/seed";
import { paperRows, paperTotals } from "./sheet";

const state = demoLedger("standard", { serviceDate: "2026-12-24", nowMs: Date.parse("2026-12-24T02:00:00Z") });

describe("印刷する予約", () => {
	it("受付用は来店時刻の順に並び、取り消した予約を含まない", () => {
		const rows = paperRows(state, "front", null);
		expect(rows.length).toBeGreaterThan(10);
		expect(rows.map((row) => row.startMs)).toEqual([...rows.map((row) => row.startMs)].sort((a, b) => a - b));
		expect(rows.some((row) => ["cancelled", "no_show", "declined"].includes(row.status))).toBe(false);
	});
	it("ホール用は卓の並び順", () => {
		const orders = paperRows(state, "hall", null).map((row) =>
			Math.min(...tableIdsOf(state, row.id).map((id) => state.tables[id]!.sortOrder), Infinity),
		);
		const seated = orders.filter((order) => order !== Infinity);
		expect(seated).toEqual([...seated].sort((a, b) => a - b));
	});
	it("時間帯を選択すると、その時間帯の予約と合計になる", () => {
		const period = state.periods[0]!;
		const rows = paperRows(state, "kitchen", period.id);
		expect(rows.every((row) => row.servicePeriodId === period.id)).toBe(true);
		const totals = paperTotals(state, rows);
		expect(totals.groups).toBe(rows.length);
		expect(totals.covers).toBe(rows.reduce((sum, row) => sum + row.partySize, 0));
	});
});
