import type { CampaignDetail, CampaignList, CampaignRule } from "@shared/contracts/ads";
import {
	BUDGET_STEPS,
	MAX_CAMPAIGN_DAYS,
	MAX_FOCUS_ITEMS,
	MAX_LEAD_DAYS,
	MIN_CAMPAIGN_DAYS,
} from "@shared/domain/ads/campaign";
import { chargeOf, poolOf } from "@shared/domain/ads/rewards";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import {
	ChipGroup,
	DateField,
	Field,
	FormStack,
	Input,
	Notice,
	Page,
	SaveBar,
	Section,
	showToast,
	Textarea,
} from "../../ui";
import { AmountInput } from "../menus/AmountInput";
import { budgetRange, draftOf, newDraft, problemsOf, toInput, type CampaignDraft } from "./draft";
import { FocusItems } from "./FocusItems";
import { adsMessages } from "./messages";
import { useAdsText } from "./parts";
import { useCampaignWrite } from "./useAds";

const OWN = "own";

/** 募集の作成と変更。保存すると詳細の画面へ移り、そこで内容を確認して審査へ提出する */
export function CampaignForm({
	list,
	rule,
	campaign,
	onDone,
}: {
	list: CampaignList;
	rule: CampaignRule;
	/** 変更のとき。省くと新しい募集 */
	campaign?: CampaignDetail;
	onDone?: () => void;
}) {
	const t = useT(adsMessages);
	const { money } = useAdsText();
	const { store } = useStore();
	const navigate = useNavigate();
	const write = useCampaignWrite();
	const id = useRef(campaign?.id ?? crypto.randomUUID()).current;
	const [initial] = useState(() => (campaign ? draftOf(campaign) : newDraft(list.today, rule)));
	const [draft, setDraft] = useState(initial);
	const [hasTried, setHasTried] = useState(false);
	/** 保存か破棄を終えて、次の画面へ移るところ */
	const [isLeaving, setIsLeaving] = useState(false);
	const set = (part: Partial<CampaignDraft>) => setDraft((now) => ({ ...now, ...part }));
	const problems = problemsOf(draft, list.today, rule);
	const { min, max } = budgetRange(rule);
	const steps = BUDGET_STEPS.map((ratio) => min * ratio);
	const [isOwnBudget, setIsOwnBudget] = useState(
		initial.budgetMinor === null || rule.minBudgetMinor === 0 || !steps.includes(initial.budgetMinor),
	);
	const showMoney = (minor: number) => money(minor, list.currency);
	const amount = problems.isBudgetInvalid ? null : draft.budgetMinor;
	const isDirty = !isLeaving && JSON.stringify(draft) !== JSON.stringify(initial);
	const isSaved = useRef(false);
	// 保存の帯が «変更なし» になってから移る。同じ描画の中で移ると、離脱の確認が出る
	useEffect(() => {
		if (!isLeaving) return;
		if (onDone) onDone();
		else void navigate(`/app/${store.id}/ads${isSaved.current ? `/${id}` : ""}`, { replace: true });
	}, [isLeaving, onDone, navigate, store.id, id]);

	const save = async () => {
		setHasTried(true);
		if (problems.hasNoTitle || problems.period || problems.isBudgetInvalid) {
			requestAnimationFrame(() => {
				const first = document.querySelector<HTMLElement>("main [aria-invalid=true], main [data-invalid=true]");
				first?.focus();
				first?.scrollIntoView({ block: "center" });
			});
			return;
		}
		const saved = campaign
			? await write.send("PUT", `/${id}`, { ...toInput(draft), lockNo: campaign.lockNo })
			: await write.send("POST", "", { ...toInput(draft), id });
		if (!saved) return;
		isSaved.current = true;
		showToast({ message: t("savedToast") });
		setIsLeaving(true);
	};
	const periodText = {
		too_early: t("too_early"),
		too_far: t("too_far", { n: MAX_LEAD_DAYS }),
		too_short: t("too_short", { n: MIN_CAMPAIGN_DAYS }),
		too_long: t("too_long", { n: MAX_CAMPAIGN_DAYS }),
	};
	const periodError = problems.period && periodText[problems.period];
	const isStartWrong = problems.period === "too_early" || problems.period === "too_far";
	return (
		<Page
			title={t(campaign ? "editTitle" : "newTitle")}
			backTo={{ to: `/app/${store.id}/ads${campaign ? `/${id}` : ""}`, label: campaign?.title ?? t("back") }}
			isDemo={list.money === "fake"}
			width="form">
			<Section title={t("content")}>
				<FormStack>
					<Field
						label={t("name")}
						isRequired
						hint={t("nameHint")}
						error={hasTried && problems.hasNoTitle ? t("required") : null}>
						<Input value={draft.title} maxLength={60} onChange={(event) => set({ title: event.target.value })} />
					</Field>
					<Field label={t("message")} hint={t("messageHint")}>
						<Textarea
							value={draft.message}
							maxLength={500}
							rows={4}
							onChange={(event) => set({ message: event.target.value })}
						/>
					</Field>
					{problems.demands.length > 0 && (
						<Notice tone="warn" title={t("demandsTitle")}>
							{problems.demands.map((demand) => (
								<p key={demand}>{t(`demand_${demand}`)}</p>
							))}
						</Notice>
					)}
				</FormStack>
			</Section>
			<Section title={t("focus")} description={t("focusHint", { max: MAX_FOCUS_ITEMS })}>
				<FocusItems
					items={list.menuItems}
					value={draft.focusMenuItemIds}
					onChange={(focusMenuItemIds) => set({ focusMenuItemIds })}
				/>
			</Section>
			<Section
				title={t("schedule")}
				description={t("scheduleHint", { min: MIN_CAMPAIGN_DAYS, max: MAX_CAMPAIGN_DAYS })}>
				<div className="flex flex-wrap gap-x-8 gap-y-4">
					<Field label={t("startsOn")} error={isStartWrong ? periodError : null}>
						<DateField
							value={draft.startsOn}
							today={list.today}
							isDisabled={(date) => date <= list.today}
							onChange={(startsOn) => set({ startsOn })}
						/>
					</Field>
					<Field label={t("endsOn")} error={isStartWrong ? null : periodError}>
						<DateField
							value={draft.endsOn}
							today={list.today}
							isDisabled={(date) => date <= draft.startsOn}
							onChange={(endsOn) => set({ endsOn })}
						/>
					</Field>
				</div>
			</Section>
			<Section title={t("budget")} description={t("budgetHint", { min: showMoney(min) })}>
				{rule.minBudgetMinor > 0 && (
					<ChipGroup
						label={t("budget")}
						options={[
							...steps.map((value) => ({ value: String(value), label: showMoney(value) })),
							{ value: OWN, label: t("budgetOwn") },
						]}
						value={isOwnBudget ? OWN : String(draft.budgetMinor)}
						onChange={(value) => {
							setIsOwnBudget(value === OWN);
							if (value !== OWN) set({ budgetMinor: Number(value) });
						}}
					/>
				)}
				{isOwnBudget && (
					<Field
						label={t("budgetOwn")}
						error={
							problems.isBudgetInvalid && (hasTried || draft.budgetMinor !== null)
								? t("budgetInvalid", { min: showMoney(min), max: max === null ? "—" : showMoney(max) })
								: null
						}>
						<AmountInput
							unit={list.currency === "JPY" ? "円" : list.currency}
							className="w-44"
							value={draft.budgetMinor}
							onChange={(budgetMinor) => set({ budgetMinor })}
						/>
					</Field>
				)}
				{list.market && (
					<p className="text-note text-ink-2">
						{t("market", { n: list.market.stores, amount: showMoney(list.market.medianMinor) })}
					</p>
				)}
			</Section>
			<Section title={t("cost")} description={t("costNote")}>
				<Cost budgetMinor={amount} rule={rule} show={showMoney} />
			</Section>
			<SaveBar
				isDirty={isDirty}
				isSaving={write.isBusy}
				onSave={() => void save()}
				onDiscard={() => setIsLeaving(true)}
				saveLabel={t(campaign ? "saveEdit" : "save")}
			/>
		</Page>
	);
}

/** お支払いの内訳。作成・詳細・お支払いの確認で同じ表を見せる */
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
	const charge = budgetMinor === null ? null : chargeOf(budgetMinor, rule);
	const rows = [
		{ label: t("budget"), value: budgetMinor },
		{ label: t("serviceFee"), value: charge === null ? null : charge - budgetMinor! },
		{ label: t("total"), value: charge, isTotal: true },
	];
	return (
		<dl className="flex flex-col border-y border-line text-body">
			{rows.map(({ label, value, isTotal }) => (
				<div
					key={label}
					className={`flex justify-between gap-3 py-2 ${isTotal ? "border-t border-line-strong font-bold" : ""}`}>
					<dt>{label}</dt>
					<dd className="tabular-nums">{value === null ? t("none") : show(value)}</dd>
				</div>
			))}
			<div className="flex justify-between gap-3 border-t border-line py-2 text-note text-ink-2">
				<dt>{t("pool")}</dt>
				<dd className="tabular-nums">{budgetMinor === null ? t("none") : show(poolOf(budgetMinor, rule))}</dd>
			</div>
		</dl>
	);
}
