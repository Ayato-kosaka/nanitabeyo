import { describe, expect, it } from "vitest";
import { demoLedger } from "../../../offline/demo/seed";
import { movableOf } from "./MoveManySheet";

const nowMs = Date.parse("2026-12-24T10:10:00Z");
const state = demoLedger("standard", { serviceDate: "2026-12-24", nowMs });

describe("まとめて移動できる予約", () => {
	it("着席中・退店済み・取り消した予約を含まない", () => {
		const rows = movableOf(state);
		expect(rows.length).toBeGreaterThan(0);
		expect(rows.every((row) => row.status === "confirmed" || row.status === "hold")).toBe(true);
	});
});
