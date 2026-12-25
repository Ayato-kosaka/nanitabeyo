import type { BillingCheck, BillingContract, BillingRule, BillingVisits } from "@shared/contracts/billing";
import { Check, Minus } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { useLocale, useT } from "../../lib/i18n";
import { formatDate } from "../../lib/time";
import { Badge, Button, Facts, Notice } from "../../ui";
import type { Organization } from "../org/OrgPage";
import { useMoney } from "../payments/money";
import { billingMessages } from "./messages";
import { VisitsSheet } from "./VisitsSheet";
import { fixPathOf, longDate, nowOf, RULE_TONES } from "./words";

/** 1 店舗の契約・割引の条件・来店の還元 */
export function StoreContract({
	organization,
	storeId,
	contract,
	currency,
}: {
	organization: Organization;
	storeId: string;
	contract: BillingContract;
	currency: string;
}) {
	const t = useT(billingMessages);
	const locale = useLocale();
	const date = (value: string) => longDate(value, locale);
	const { trialEndsOn, cancelOn, status, rules, visits } = contract;
	return (
		<div className="flex flex-col gap-6">
			<Facts
				items={[
					{ label: t("plan"), value: contract.planName },
					{ label: t("items"), value: contract.items.join(locale === "ja" ? "・" : ", ") },
					{ label: t("startedOn"), value: date(contract.startedOn) },
				]}
			/>
			{status === "trialing" && trialEndsOn && <Notice>{t("trialUntil", { date: date(trialEndsOn) })}</Notice>}
			{status !== "cancelled" && cancelOn && <Notice tone="warn">{t("cancelOn", { date: date(cancelOn) })}</Notice>}
			{status !== "cancelled" && rules.length > 0 && (
				<div className="flex flex-col gap-3">
					<h3 className="text-body font-bold">{t("discounts")}</h3>
					{rules.map((rule) => (
						<Rule key={rule.rule} organization={organization} storeId={storeId} rule={rule} currency={currency} />
					))}
				</div>
			)}
			{status !== "cancelled" && visits && (
				<Visits organization={organization} storeId={storeId} visits={visits} currency={currency} />
			)}
		</div>
	);
}

function Rule({
	organization,
	storeId,
	rule,
	currency,
}: {
	organization: Organization;
	storeId: string;
	rule: BillingRule;
	currency: string;
}) {
	const t = useT(billingMessages);
	const locale = useLocale();
	const money = useMoney(currency);
	const { checks, state, graceDaysLeft, judgedOn } = rule;
	const met = checks.filter((check) => check.isMet).length;
	return (
		<section aria-label={rule.name} className="flex flex-col gap-2 border-t border-line pt-3">
			<div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
				<h4 className="min-w-0 text-body font-semibold">{rule.name}</h4>
				<span className="flex items-center gap-2.5">
					<span className="text-body tabular-nums">{t("perMonth", { amount: money(rule.amountMinor) })}</span>
					<Badge tone={RULE_TONES[state]}>{t(`rule_${state}`, { n: graceDaysLeft })}</Badge>
				</span>
			</div>
			{judgedOn === null ? (
				<p className="text-note text-ink-3">{t("ruleWaiting")}</p>
			) : (
				<>
					{state === "grace" && <Notice tone="warn">{t("ruleGrace", { n: graceDaysLeft })}</Notice>}
					<ul className="flex flex-col divide-y divide-line">
						{checks.map((check) => (
							<CheckRow
								key={check.check}
								check={check}
								// 自分が開けない店舗の画面へは案内しない
								to={organization.stores.some((store) => store.id === storeId) ? fixPathOf(storeId, check.check) : null}
							/>
						))}
					</ul>
					<p className="text-note text-ink-3">
						{t("ruleProgress", { n: met, all: checks.length, date: formatDate(judgedOn, locale) })}
					</p>
				</>
			)}
		</section>
	);
}

function CheckRow({ check, to }: { check: BillingCheck; to: string | null }) {
	const t = useT(billingMessages);
	const now = nowOf(check);
	return (
		<li className="flex min-h-tap items-center gap-2.5 py-1.5">
			{check.isMet ? (
				<Check aria-label={t("met")} className="size-5 shrink-0 text-ok" />
			) : (
				<Minus aria-label={t("notMet")} className="size-5 shrink-0 text-ink-3" />
			)}
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="text-body">{t(`check_${check.check}`, { n: check.need })}</span>
				{now && <span className="text-note text-ink-3">{t(now.key, now.params)}</span>}
			</span>
			{!check.isMet && to && (
				<Link
					to={to}
					className="inline-flex min-h-tap shrink-0 items-center font-medium text-link hover-fine:underline hover-fine:underline-offset-4">
					{t("fix")}
				</Link>
			)}
		</li>
	);
}

function Visits({
	organization,
	storeId,
	visits,
	currency,
}: {
	organization: Organization;
	storeId: string;
	visits: BillingVisits;
	currency: string;
}) {
	const t = useT(billingMessages);
	const money = useMoney(currency);
	const [isOpen, setIsOpen] = useState(false);
	const { blockedBy, visitsToCap, countedVisits, pendingVisits, reviewVisits } = visits;
	const groups = (n: number) => t("visitsGroups", { n });
	return (
		<section aria-label={t("visitsTitle")} className="flex flex-col gap-2 border-t border-line pt-3">
			<h3 className="text-body font-bold">{t("visitsTitle")}</h3>
			<p className="max-w-[60ch] text-note text-ink-2">
				{t("visitsBody", { amount: money(visits.perVisitMinor) })}
				{blockedBy && t("visitsBlocked", { rule: blockedBy })}
			</p>
			{!blockedBy && (
				<>
					<dl className="grid max-w-md grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 py-1 text-body tabular-nums">
						<dt>{t("visitsCount")}</dt>
						<dd className="text-right">{groups(countedVisits)}</dd>
						{pendingVisits > 0 && (
							<>
								<dt className="pl-3 text-ink-3">{t("visitsPending")}</dt>
								<dd className="text-right text-ink-3">{groups(pendingVisits)}</dd>
							</>
						)}
						{reviewVisits > 0 && (
							<>
								<dt className="pl-3 text-ink-3">{t("visitsReview")}</dt>
								<dd className="text-right text-ink-3">{groups(reviewVisits)}</dd>
							</>
						)}
						<dt>{t("visitsEarned")}</dt>
						<dd className="text-right">{money(Math.min(visits.earnedMinor, visits.capMinor))}</dd>
						<dt>{t("visitsCap")}</dt>
						<dd className="text-right">{money(visits.capMinor)}</dd>
					</dl>
					<p className="text-note text-ink-2">
						{visitsToCap > 0 ? t("visitsToCap", { n: visitsToCap }) : t("visitsFull")}
					</p>
				</>
			)}
			<Button className="self-start" onClick={() => setIsOpen(true)}>
				{t("visitsOpen")}
			</Button>
			{isOpen && <VisitsSheet organizationId={organization.id} storeId={storeId} onClose={() => setIsOpen(false)} />}
		</section>
	);
}
