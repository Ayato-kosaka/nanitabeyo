import type { ReservationPolicy } from "@shared/contracts/payments";
import { describe, expect, it } from "vitest";
import { draftOf, FIELD_OF, nextTier, problemsOf, templateOf, tierKeyOf, toInput, withTierKey } from "./draft";

const filled = { ...templateOf("seat", "席だけ"), averageSpendMinor: 6_000, basisNote: "お一人の平均から" };

describe("カードの決まりの編集", () => {
	it("はじめの値は率だけ。金額と考え方を書くまで公開させない", () => {
		expect(problemsOf(templateOf("course", "コース"))).toEqual(["basis_required"]);
		expect(problemsOf(templateOf("seat", "席だけ")).sort()).toEqual(["average_required", "basis_required"]);
		expect(problemsOf(filled)).toEqual([]);
		expect(problemsOf({ ...filled, name: "  " })).toEqual(["name_required"]);
	});
	it("見えていない欄の古い額は送らない", () => {
		const input = toInput({ ...filled, base: "amount", amountMinor: 3_000 });
		expect(input).toMatchObject({ amountMinor: 3_000, averageSpendMinor: null });
		expect(toInput({ ...filled, amountMinor: 3_000 })).toMatchObject({ amountMinor: null, averageSpendMinor: 6_000 });
		const seatOnly = toInput({ ...filled, conditions: { ...filled.conditions, courseIds: ["a"] } });
		expect(seatOnly.conditions.courseIds).toEqual([]);
		expect(toInput({ ...filled, kind: "none", autoChargeAfterHours: 24 })).toMatchObject({
			tiers: [],
			noShowRateBp: 0,
			autoChargeAfterHours: null,
		});
	});
	it("«決まった額» を選んで空のままなら、コースの代金の決まりに化けさせず、額を書いてもらう", () => {
		const course = { ...templateOf("course", "コース"), basisNote: "仕入れ", base: "amount" as const };
		expect(problemsOf(course)).toEqual(["amount_required"]);
		expect(FIELD_OF.amount_required).toBe("amount");
	});
	it("保存した決まりを開いて、触らずに送ると同じ中身になる", () => {
		const saved: ReservationPolicy = {
			...toInput({ ...filled, base: "amount", amountMinor: 3_000 }),
			id: "id",
			policyKey: "key",
			version: 3,
			publishedMs: 0,
		};
		expect({ ...toInput(draftOf(saved)), id: "id", policyKey: "key", version: 3, publishedMs: 0 }).toEqual(saved);
	});
	it("段は、いちばん早い段の前へ足す", () => {
		const { tiers } = templateOf("course", "コース");
		expect(nextTier(tiers)).toEqual({ unit: "day", before: 2, rateBp: 1_000 });
		expect(nextTier([])).toEqual({ unit: "day", before: 0, rateBp: 5_000 });
		const hour = withTierKey({ unit: "day", before: 1, rateBp: 3_000, minute: 1_080 }, "hour:3");
		expect(hour).toEqual({ unit: "hour", before: 3, rateBp: 3_000, minute: null });
		expect(tierKeyOf(hour)).toBe("hour:3");
	});
});
