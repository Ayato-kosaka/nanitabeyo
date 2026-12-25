import type { CampaignRule } from "@shared/contracts/ads";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Cost } from "./Cost";

const rule: CampaignRule = {
	version: 1,
	creatorRateBp: 7000,
	surchargeBp: 1000,
	capPerCreatorBp: 5000,
	minBudgetMinor: 1000,
	attributionDays: 14,
	kinds: ["visit"],
};
const show = (minor: number) => `${minor.toLocaleString("en-US")}円`;
const textOf = (extra: Partial<CampaignRule> = {}, budgetMinor: number | null = 1000) => {
	const { container } = render(<Cost budgetMinor={budgetMinor} rule={{ ...rule, ...extra }} show={show} />);
	return container.textContent ?? "";
};

describe("支払額の内訳", () => {
	it("支払額と、投稿者への分配の上限・運営の費用を、規則の版の率で表示する", () => {
		const text = textOf();
		for (const part of ["1,100円", "最大 700円", "300円", "最大 70%", "30%"]) expect(text).toContain(part);
		// 率を変えた版では、説明の数字も変わる
		const other = textOf({ creatorRateBp: 6500 });
		expect(other).toContain("最大 65%");
		expect(other).toContain("35%");
		expect(other).not.toContain("70%");
	});

	it("1 名あたりの上限を超えた分の再配分と、返金の条件・返金しない額を説明する", () => {
		expect(textOf()).toMatch(/1 名.*50%.*再配分.*返金/);
		expect(textOf()).toMatch(/成果が 0 件の場合は、支払額の全額を返金.*サービスの運営費とサービス利用料は返金しません/);
		expect(textOf({ capPerCreatorBp: null })).not.toContain("50%");
		expect(textOf({ capPerCreatorBp: null })).toContain("返金");
	});

	it("「カード手数料」と表示しない。金額が決まらないときは、額を表示しない", () => {
		expect(textOf()).not.toMatch(/カード|決済手数料|手数料の上乗せ/);
		expect(textOf({}, null)).not.toContain("円");
		expect(screen.getAllByText("—").length).toBeGreaterThan(0);
	});
});
