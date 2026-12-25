import type { CampaignRule } from "@shared/contracts/ads";
import { chargeOf, poolOf } from "@shared/domain/ads/rewards";
import { useT } from "../../lib/i18n";
import { adsMessages } from "./messages";

const percentOf = (rateBp: number) => `${rateBp / 100}%`;

/**
 * 支払額の内訳と、広告原資の使途。作成・詳細・支払いの確認で同じ内容を表示する。
 *
 * 【設計】率は規則の版の値を差し込む。1 名あたりの上限を超えた分は、ほかの投稿者へ再配分する。それでも残る額が
 * あるため、投稿者への分配には «最大» を付け、残った額を店舗へ返金する条件を併記する。
 */
export function Cost({
	budgetMinor,
	rule,
	show,
}: {
	budgetMinor: number | null;
	rule: CampaignRule;
	show: (minor: number) => string;
}) {
	const t = useT(adsMessages);
	const { creatorRateBp, capPerCreatorBp } = rule;
	const rates = { creator: percentOf(creatorRateBp), platform: percentOf(10_000 - creatorRateBp) };
	const charge = budgetMinor === null ? null : chargeOf(budgetMinor, rule);
	const pool = budgetMinor === null ? null : poolOf(budgetMinor, rule);
	const amount = (minor: number | null) => (minor === null ? t("none") : show(minor));
	const row = (label: string, value: string, look = "") => (
		<div className={`flex justify-between gap-3 py-2 ${look}`}>
			<dt>{label}</dt>
			<dd className="shrink-0 tabular-nums">{value}</dd>
		</div>
	);
	const part = "pl-4 text-note text-ink-2";
	return (
		<div className="flex flex-col gap-3">
			<dl className="flex flex-col border-y border-line text-body">
				{row(t("budget"), amount(budgetMinor))}
				{row(t("creatorShare", rates), pool === null ? t("none") : t("upTo", { amount: show(pool) }), part)}
				{row(t("platformShare", rates), amount(pool === null ? null : budgetMinor! - pool), part)}
				{row(t("serviceFee"), amount(charge === null ? null : charge - budgetMinor!))}
				{row(t("total"), amount(charge), "border-t border-line-strong font-bold")}
			</dl>
			<ul className="flex list-disc flex-col gap-1.5 pl-5 text-note text-ink-2">
				<li>{t("shareNote", rates)}</li>
				<li>{t("feeNote")}</li>
				{capPerCreatorBp !== null && <li>{t("capNote", { cap: percentOf(capPerCreatorBp) })}</li>}
				<li>{t("refundNote")}</li>
			</ul>
		</div>
	);
}
