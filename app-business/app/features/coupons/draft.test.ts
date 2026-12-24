import type { CouponView } from "@shared/contracts/coupons";
import { describe, expect, it } from "vitest";
import { copyOf, newDraft, premiumOf, problemsOf, toFields } from "./draft";
import { ONCE_DAYS } from "./text";

const TODAY = "2026-12-24";
const item = { ...newDraft(TODAY), title: "デザート 1 品", benefitMinor: 600 };

describe("クーポンの入力", () => {
	it("上限を超える無料提供は保存できず、足りる最低会計額を案内できる", () => {
		expect(problemsOf(item, "JPY")).toEqual(["over_premium_limit"]);
		const { minSpend, total } = premiumOf(item);
		expect(total).toBe(600);
		expect(problemsOf({ ...item, minSpendMinor: minSpend }, "JPY")).toEqual([]);
		expect(problemsOf({ ...item, minSpendMinor: minSpend - 1 }, "JPY")).toEqual(["over_premium_limit"]);
	});
	it("種類を替えると、合わない欄は送らない。割引には景品の上限が無い", () => {
		const percent = { ...item, benefitKind: "percent_off" as const, percentBp: 1500, perPartyLimit: 3 };
		expect(toFields(percent)).toMatchObject({ benefitMinor: null, percentBp: 1500, perPartyLimit: 1 });
		expect(problemsOf(percent, "JPY")).toEqual([]);
		expect(toFields({ ...percent, benefitKind: "amount_off" })).toMatchObject({ benefitMinor: 600, percentBp: null });
	});
	it("最低会計額を «指定する» にして空のままなら、条件なしとして保存しない", () => {
		const draft = { ...item, benefitKind: "amount_off" as const, minSpendMinor: null };
		expect(problemsOf(draft, "JPY")).toEqual(["min_spend_invalid"]);
	});
	it("初めての方向けは、1 回限りとして送る", () => {
		expect(toFields({ ...item, audience: "first_visit" }).reuseDays).toBe(ONCE_DAYS);
	});
	it("終わったクーポンの複製は、今日からの期間になる", () => {
		const past = { ...item, validFrom: "2026-10-01", validUntil: "2026-11-30" } as unknown as CouponView;
		expect(copyOf(past, TODAY)).toMatchObject({ validFrom: TODAY, validUntil: newDraft(TODAY).validUntil });
		const running = { ...past, validUntil: "2027-01-31" };
		expect(copyOf(running, TODAY)).toMatchObject({ validFrom: TODAY, validUntil: "2027-01-31" });
	});
});
