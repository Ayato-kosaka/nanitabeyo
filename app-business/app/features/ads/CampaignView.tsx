import { CAMPAIGN_TERMS_VERSION, type CampaignDetail, type CampaignPost } from "@shared/contracts/ads";
import { campaignActions, isPaidStatus, MIN_CAMPAIGN_DAYS } from "@shared/domain/ads/campaign";
import { REWARD_KINDS } from "@shared/domain/ads/rewards";
import { addDays } from "@shared/domain/serviceDate";
import { useState, type ReactNode } from "react";
import { useParams, useSearchParams } from "react-router";
import { isApiError } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import {
	Button,
	ConfirmDialog,
	EmptyState,
	ErrorState,
	Facts,
	LinkButton,
	Notice,
	Page,
	Section,
	showToast,
	SkeletonRows,
	Table,
	type Column,
} from "../../ui";
import { Figure, Figures } from "../analytics/Figure";
import { useStoreLink } from "../analytics/format";
import { CampaignForm } from "./CampaignForm";
import { Cost } from "./Cost";
import { adsMessages } from "./messages";
import { MoneyNotice, StatusBadge, useAdsText } from "./parts";
import { SubmitDialog } from "./SubmitDialog";
import { useCampaign, useCampaigns, useCampaignWrite } from "./useAds";

type Asking = "submit" | "pay" | "discard" | "cancel";

/** 募集 1 件。いまの状態と次にすることを先頭に出し、その下に成果と内容を並べる */
export function CampaignView() {
	const t = useT(adsMessages);
	const { store } = useStore();
	const { adId = "" } = useParams();
	const [params, setParams] = useSearchParams();
	const { data: campaign, error, refetch } = useCampaign(adId);
	const isEditing = params.get("edit") === "1" && campaign && campaignActions(campaign.status).includes("edit");
	const backTo = { to: `/app/${store.id}/ads`, label: t("back") };
	if (isEditing) return <EditCampaign campaign={campaign} onDone={() => setParams({}, { replace: true })} />;
	if (campaign) return <Loaded campaign={campaign} backTo={backTo} onEdit={() => setParams({ edit: "1" })} />;
	const isMissing = isApiError(error) && error.kind === "not_found";
	return (
		<Page title={t("title")} backTo={backTo}>
			{isMissing ? (
				<EmptyState title={t("notFoundTitle")} action={<LinkButton to={backTo.to}>{t("back")}</LinkButton>} />
			) : error ? (
				<ErrorState error={error} onRetry={() => void refetch()} />
			) : (
				<SkeletonRows />
			)}
		</Page>
	);
}

function EditCampaign({ campaign, onDone }: { campaign: CampaignDetail; onDone: () => void }) {
	const t = useT(adsMessages);
	const { data: list, error, refetch } = useCampaigns();
	if (list) return <CampaignForm list={list} rule={list.rule ?? campaign.rule} campaign={campaign} onDone={onDone} />;
	return (
		<Page title={t("editTitle")} width="form">
			{error ? <ErrorState error={error} onRetry={() => void refetch()} /> : <SkeletonRows />}
		</Page>
	);
}

function Loaded({
	campaign,
	backTo,
	onEdit,
}: {
	campaign: CampaignDetail;
	backTo: { to: string; label: string };
	onEdit: () => void;
}) {
	const t = useT(adsMessages);
	const text = useAdsText();
	const { can } = useStore();
	const write = useCampaignWrite();
	const [asking, setAsking] = useState<Asking | null>(null);
	const { status, money, currency, lockNo } = campaign;
	const show = (minor: number) => text.money(minor, currency);
	const actions = campaignActions(status);
	const allows = (action: (typeof actions)[number]) => actions.includes(action);
	const run = async (step: string, message: string, extra?: object) => {
		const done = await write.send("POST", `/${campaign.id}/${step}`, { lockNo, ...extra });
		setAsking(null);
		if (done) showToast({ message });
	};
	const [from, to] = [text.date(campaign.startsOn), text.date(campaign.endsOn)];
	const dialogs: Record<
		Exclude<Asking, "submit">,
		{ title: string; body: ReactNode; label: string; onConfirm: () => void }
	> = {
		pay: {
			title: t("payTitle", { amount: show(campaign.chargeMinor) }),
			body: (
				<div className="flex flex-col gap-3">
					<p>{t("payBody", { from, to })}</p>
					<Cost budgetMinor={campaign.budgetMinor} rule={campaign.rule} show={show} />
					{money === "fake" && <p className="font-semibold">{t("payDemo")}</p>}
				</div>
			),
			label: t("pay", { amount: show(campaign.chargeMinor) }),
			onConfirm: () => void run("pay", t("paidToast")),
		},
		discard: {
			title: t("discardTitle"),
			body: t("discardBody"),
			label: t("discard"),
			onConfirm: () => void run("discard", t("canceledToast")),
		},
		cancel: {
			title: t("discardTitle"),
			body: t(status === "scheduled" ? "cancelBeforeBody" : "cancelActiveBody"),
			label: t("discard"),
			onConfirm: () => void run("cancel", t(status === "scheduled" ? "canceledToast" : "endedToast")),
		},
	};
	const dialog = asking && asking !== "submit" ? dialogs[asking] : null;
	const canPay = can("ads:pay");
	return (
		<Page title={campaign.title} backTo={backTo} isDemo={money === "fake"}>
			<div className="flex max-w-[860px] flex-col gap-6">
				<div className="flex flex-wrap items-center gap-3">
					<StatusBadge status={status} />
					<span className="text-body text-ink-2">{text.period(campaign)}</span>
				</div>
				<NextStep
					campaign={campaign}
					canPay={canPay}
					isBusy={write.isBusy}
					onAsk={setAsking}
					onEdit={onEdit}
					onRun={(step, message) => void run(step, message)}
				/>
				{campaign.figures && <Results campaign={campaign} figures={campaign.figures} show={show} />}
				<Section title={t("conditions")}>
					<Facts
						items={[
							{ label: t("factPeriod"), value: text.period(campaign) },
							{
								label: t("factMessage"),
								value: campaign.message ? <span className="whitespace-pre-wrap">{campaign.message}</span> : t("none"),
							},
							{
								label: t("factFocus"),
								value: campaign.focusItems.map(({ name }) => name).join("、") || t("factFocusAll"),
							},
						]}
					/>
				</Section>
				<Section title={t("cost")} className="max-w-[560px]">
					<Cost budgetMinor={campaign.budgetMinor} rule={campaign.rule} show={show} />
				</Section>
				{(allows("discard") || (allows("cancel") && canPay)) && (
					<div>
						<Button variant="quiet" onClick={() => setAsking(allows("discard") ? "discard" : "cancel")}>
							{t("discard")}
						</Button>
					</div>
				)}
			</div>
			{asking === "submit" && (
				<SubmitDialog
					isBusy={write.isBusy}
					onClose={() => setAsking(null)}
					onSubmit={() => void run("submit", t("submittedToast"), { termsVersion: CAMPAIGN_TERMS_VERSION })}
				/>
			)}
			{dialog && (
				<ConfirmDialog
					isOpen
					isDanger={asking === "discard" || asking === "cancel"}
					isBusy={write.isBusy}
					title={dialog.title}
					body={dialog.body}
					confirmLabel={dialog.label}
					onClose={() => setAsking(null)}
					onConfirm={dialog.onConfirm}
				/>
			)}
		</Page>
	);
}

/** いまの状態の説明と、次にする操作 1 つ */
function NextStep({
	campaign,
	canPay,
	isBusy,
	onAsk,
	onEdit,
	onRun,
}: {
	campaign: CampaignDetail;
	canPay: boolean;
	isBusy: boolean;
	onAsk: (asking: Asking) => void;
	onEdit: () => void;
	onRun: (step: string, message: string) => void;
}) {
	const t = useT(adsMessages);
	const text = useAdsText();
	const link = useStoreLink();
	const { data: list } = useCampaigns();
	const { status, money, demands } = campaign;
	const edit = <Button onClick={onEdit}>{t("edit")}</Button>;
	switch (status) {
		case "draft":
		case "rejected": {
			const verifyPath = link("verify");
			if (list && !list.isVerified) {
				return (
					<Notice
						tone="warn"
						title={t("notVerifiedTitle")}
						action={verifyPath && <LinkButton to={verifyPath}>{t("toVerify")}</LinkButton>}>
						<p>{t("notVerifiedBody")}</p>
					</Notice>
				);
			}
			const actions = (
				<div className="flex flex-wrap gap-2">
					{edit}
					{demands.length === 0 && (
						<Button variant="primary" onClick={() => onAsk("submit")}>
							{t("submit")}
						</Button>
					)}
				</div>
			);
			const isRejected = status === "rejected";
			if (!isRejected && demands.length === 0) return <Notice title={t("draftNotice")} action={actions} />;
			return (
				<Notice tone="warn" title={t(isRejected ? "rejectedNotice" : "demandsTitle")} action={actions}>
					{isRejected && <p className="whitespace-pre-wrap">{campaign.reviewNote}</p>}
					{demands.map((demand) => (
						<p key={demand}>{t(`demand_${demand}`)}</p>
					))}
				</Notice>
			);
		}
		case "in_review":
			return (
				<Notice
					title={t("reviewNotice")}
					action={
						<Button isBusy={isBusy} onClick={() => onRun("withdraw", t("withdrawnToast"))}>
							{t("withdraw")}
						</Button>
					}
				/>
			);
		case "awaiting_payment":
			if (money === "off") return <MoneyNotice mode={money} />;
			return (
				<Notice
					tone="warn"
					title={t("payNotice")}
					action={
						canPay && (
							<Button variant="primary" onClick={() => onAsk("pay")}>
								{t("pay", { amount: text.money(campaign.chargeMinor, campaign.currency) })}
							</Button>
						)
					}>
					<p>{t("payDue", { date: text.date(addDays(campaign.endsOn, 1 - MIN_CAMPAIGN_DAYS)) })}</p>
					{!canPay && <p>{t("payOwnerOnly")}</p>}
				</Notice>
			);
		case "scheduled":
			return <Notice title={t("scheduledNotice", { date: text.date(campaign.startsOn) })} />;
		case "active":
			return (
				<div>
					<Button isBusy={isBusy} onClick={() => onRun("pause", t("pausedToast"))}>
						{t("pause")}
					</Button>
				</div>
			);
		case "paused":
			return (
				<Notice
					tone="warn"
					title={t("pausedNotice")}
					action={
						<Button isBusy={isBusy} onClick={() => onRun("resume", t("resumedToast"))}>
							{t("resume")}
						</Button>
					}
				/>
			);
		case "ended":
			return <Notice title={t("endedNotice", { date: text.date(campaign.settlesOn) })} />;
		case "settling":
			return <Notice title={t("settlingNotice")} />;
		case "canceled":
			return <Notice title={t("canceledNotice")} />;
		case "settled":
			return null;
	}
}

function Results({
	campaign,
	figures,
	show,
}: {
	campaign: CampaignDetail;
	figures: NonNullable<CampaignDetail["figures"]>;
	show: (minor: number) => string;
}) {
	const t = useT(adsMessages);
	const { settlement, status, chargeMinor } = campaign;
	const count = (key: "items" | "people" | "times", n: number | null) =>
		n === null ? t("hidden") : t(key, { n: n.toLocaleString("ja-JP") });
	const spent = settlement ? chargeMinor - settlement.refundMinor : chargeMinor;
	const { date } = useAdsText();
	const { store } = useStore();
	const dayOf = (ms: number) => date(new Date(ms).toLocaleDateString("sv-SE", { timeZone: store.timeZone }));
	const columns: Column<CampaignPost>[] = [
		{ key: "dish", header: t("dish"), isTitle: true, cell: (post) => post.dishName },
		{
			key: "posted",
			header: t("postedOn"),
			cell: (post) => dayOf(post.createdMs),
		},
		...REWARD_KINDS.map((kind) => ({
			key: kind,
			header: t(kind),
			align: "right" as const,
			cell: (post: CampaignPost) => count("items", post[kind]),
		})),
	];
	return (
		<>
			{settlement && (
				<Section title={t("settlement")}>
					<Figures>
						<Figure label={t("distributed")} value={show(settlement.distributedMinor)} />
						<Figure label={t("refund")} value={show(settlement.refundMinor)} />
					</Figures>
					{settlement.adjustedMs !== null && (
						<p className="text-note text-ink-2">{t("adjusted", { date: dayOf(settlement.adjustedMs) })}</p>
					)}
				</Section>
			)}
			<Section title={t("results")} description={t("resultsNote")}>
				<Figures>
					<Figure label={t("figurePosts")} value={count("items", figures.posts)} />
					<Figure label={t("impressions")} value={count("times", figures.impressions)} />
					<Figure label={t("viewers")} value={count("people", figures.viewers)} />
					<Figure label={t("saves")} value={count("items", figures.saves)} />
					{REWARD_KINDS.map((kind) => (
						<Figure key={kind} label={t(kind)} value={count("items", figures[kind])} />
					))}
					{isPaidStatus(status) && (
						<Figure
							label={t("perVisit")}
							value={figures.visit === 0 ? t("none") : show(Math.round(spent / figures.visit))}
						/>
					)}
				</Figures>
			</Section>
			<Section title={t("postList")}>
				<Table
					caption={t("postList")}
					columns={columns}
					rows={campaign.postList}
					rowKey={(post) => post.dishMediaId}
					empty={<p className="border-y border-line py-3 text-body text-ink-3">{t("postListEmpty")}</p>}
				/>
			</Section>
		</>
	);
}
