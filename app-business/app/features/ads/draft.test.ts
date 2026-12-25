import type { CampaignRule } from "@shared/contracts/ads";
import { describe, expect, it } from "vitest";
import { newDraft, problemsOf, toInput } from "./draft";

const rule: CampaignRule = {
	version: 1,
	creatorRateBp: 7000,
	surchargeBp: 1000,
	capPerCreatorBp: null,
	minBudgetMinor: 100,
	attributionDays: 14,
	kinds: ["visit"],
};
const TODAY = "2026-12-24";

describe("募集の下書き", () => {
	it("最初の値は、名前を入れるだけで保存できる", () => {
		const draft = { ...newDraft(TODAY, rule), title: " 冬の鍋 " };
		expect(problemsOf(draft, TODAY, rule)).toEqual({
			hasNoTitle: false,
			period: null,
			isBudgetInvalid: false,
			demands: [],
		});
		expect(toInput(draft)).toMatchObject({ title: "冬の鍋", message: null, budgetMinor: 100 });
	});

	it("期間・予算・投稿の内容の指定を、保存の前に知らせる", () => {
		const draft = {
			...newDraft(TODAY, rule),
			message: "#冬の鍋 を付けて投稿してください",
			startsOn: TODAY,
			budgetMinor: 10_001,
		};
		expect(problemsOf(draft, TODAY, rule)).toEqual({
			hasNoTitle: true,
			period: "too_early",
			isBudgetInvalid: true,
			demands: ["hashtag"],
		});
	});
});
