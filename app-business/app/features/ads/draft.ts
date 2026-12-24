import type { CampaignDetail, CampaignInput, CampaignRule } from "@shared/contracts/ads";
import { demandsIn, MAX_BUDGET_RATIO, periodProblem } from "@shared/domain/ads/campaign";
import { addDays } from "@shared/domain/serviceDate";

export type CampaignDraft = {
	title: string;
	message: string;
	focusMenuItemIds: string[];
	startsOn: string;
	endsOn: string;
	budgetMinor: number | null;
};

/** 審査とお支払いにかかる日数を見込んで、1 週間後から 30 日間を最初の値にする */
export const newDraft = (today: string, rule: CampaignRule): CampaignDraft => ({
	title: "",
	message: "",
	focusMenuItemIds: [],
	startsOn: addDays(today, 7),
	endsOn: addDays(today, 36),
	budgetMinor: rule.minBudgetMinor > 0 ? rule.minBudgetMinor : null,
});
export const draftOf = (campaign: CampaignDetail): CampaignDraft => ({
	title: campaign.title,
	message: campaign.message ?? "",
	focusMenuItemIds: campaign.focusItems.map(({ id }) => id),
	startsOn: campaign.startsOn,
	endsOn: campaign.endsOn,
	budgetMinor: campaign.budgetMinor,
});

export const budgetRange = ({ minBudgetMinor }: CampaignRule) => {
	const min = Math.max(1, minBudgetMinor);
	return { min, max: minBudgetMinor > 0 ? min * MAX_BUDGET_RATIO : null };
};

/** 保存する前に、その欄の下へ出す理由。API も同じ規則で断る */
export function problemsOf(draft: CampaignDraft, today: string, rule: CampaignRule) {
	const { min, max } = budgetRange(rule);
	const { budgetMinor } = draft;
	return {
		hasNoTitle: draft.title.trim() === "",
		period: periodProblem(draft, today),
		isBudgetInvalid: budgetMinor === null || budgetMinor < min || (max !== null && budgetMinor > max),
		demands: demandsIn(`${draft.title}\n${draft.message}`),
	};
}
export const toInput = ({ message, budgetMinor, ...draft }: CampaignDraft): CampaignInput => ({
	...draft,
	title: draft.title.trim(),
	message: message.trim() || null,
	budgetMinor: budgetMinor ?? 0,
});
