import type { AdminCampaignDetail, AdminOutcome } from "@shared/contracts/ads";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router";
import { apiFetch, isApiError } from "../../../lib/api";
import { env } from "../../../lib/env";
import { useT } from "../../../lib/i18n";
import {
	Badge,
	Button,
	ConfirmDialog,
	EmptyState,
	ErrorState,
	Facts,
	Field,
	LinkButton,
	Notice,
	Page,
	Section,
	SkeletonRows,
	Table,
	Textarea,
	type Column,
} from "../../../ui";
import { Figure, Figures } from "../../analytics/Figure";
import { FormError } from "../../store-setup/SettingsPage";
import { StatusBadge, useAdsText } from "../parts";
import { adsOpsMessages } from "./messages";
import { opsAdsKey, useOpsAdsSend } from "./useOpsAds";

const moment = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "medium", timeStyle: "short" });
/** 最初に並べる成果の数 */
const SHOWN = 30;
/** 成果を数えている状態。除外と元に戻す操作ができる */
const COUNTING = new Set(["active", "paused", "ended", "settling"]);

/** 募集 1 件の審査と精算 */
export function CampaignReview() {
	const t = useT(adsOpsMessages);
	const { campaignId = "" } = useParams();
	const { data, error, refetch } = useQuery({
		queryKey: opsAdsKey("detail", campaignId),
		networkMode: "always",
		queryFn: ({ signal }) => apiFetch<AdminCampaignDetail>(`/v1/admin/ads/campaigns/${campaignId}`, { signal }),
	});
	const backTo = { to: "/ops/ads", label: t("backToList") };
	if (data) return <Loaded campaign={data} backTo={backTo} />;
	return (
		<Page title={t("title")} backTo={backTo}>
			{isApiError(error) && error.kind === "not_found" ? (
				<EmptyState title={t("notFound")} action={<LinkButton to={backTo.to}>{t("backToList")}</LinkButton>} />
			) : error ? (
				<ErrorState error={error} onRetry={() => void refetch()} />
			) : (
				<SkeletonRows />
			)}
		</Page>
	);
}

function Loaded({ campaign, backTo }: { campaign: AdminCampaignDetail; backTo: { to: string; label: string } }) {
	const t = useT(adsOpsMessages);
	const text = useAdsText();
	const show = (minor: number) => text.money(minor, campaign.currency);
	const isCounted = COUNTING.has(campaign.status) || campaign.status === "settled";
	return (
		<Page title={campaign.title} backTo={backTo}>
			<div className="flex max-w-[860px] flex-col gap-6">
				<div className="flex flex-wrap items-center gap-3">
					<StatusBadge status={campaign.status} />
					<span className="text-body text-ink-2">{`${campaign.organizationName}・${campaign.storeName}`}</span>
				</div>
				<Section title={t("content")}>
					<Facts
						items={[
							{ label: t("period"), value: text.period(campaign) },
							{ label: t("budget"), value: show(campaign.budgetMinor) },
							{ label: t("charge"), value: show(campaign.chargeMinor) },
							{
								label: t("message"),
								value: <span className="whitespace-pre-wrap">{campaign.message ?? t("none")}</span>,
							},
							{
								label: t("focus"),
								value: campaign.focusItems.map(({ name }) => name).join("、") || t("focusAll"),
							},
						]}
					/>
				</Section>
				{campaign.status === "in_review" && <Review key={campaign.lockNo} campaign={campaign} />}
				{campaign.status === "rejected" && campaign.reviewNote && (
					<Notice title={t("lastNote")}>
						<p className="whitespace-pre-wrap">{campaign.reviewNote}</p>
					</Notice>
				)}
				{isCounted && <Settlement campaign={campaign} show={show} />}
				{isCounted && <Outcomes campaign={campaign} />}
			</div>
		</Page>
	);
}

function Review({ campaign }: { campaign: AdminCampaignDetail }) {
	const t = useT(adsOpsMessages);
	const { send, isBusy, error } = useOpsAdsSend();
	const [note, setNote] = useState("");
	const [isMissing, setIsMissing] = useState(false);
	const [asking, setAsking] = useState<"approve" | "reject" | null>(null);
	const isApproved = asking === "approve";
	const hasDemands = campaign.demands.length > 0;
	return (
		<Section title={t("checksTitle")}>
			{hasDemands && <Notice tone="warn" title={t("demands")} />}
			<ul className="flex list-disc flex-col gap-1 pl-5 text-body">
				{(["check_free", "check_law", "check_store"] as const).map((key) => (
					<li key={key}>{t(key)}</li>
				))}
			</ul>
			<Field label={t("note")} hint={t("noteHint")} error={isMissing && !note.trim() ? t("noteRequired") : null}>
				<Textarea rows={3} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
			</Field>
			<FormError text={error} />
			<div className="flex flex-wrap gap-2">
				{!hasDemands && (
					<Button variant="primary" onClick={() => setAsking("approve")}>
						{t("approve")}
					</Button>
				)}
				<Button onClick={() => (note.trim() ? setAsking("reject") : setIsMissing(true))}>{t("reject")}</Button>
			</div>
			<ConfirmDialog
				isOpen={asking !== null}
				isBusy={isBusy}
				isDanger={false}
				title={t(isApproved ? "approveTitle" : "rejectTitle")}
				body={t(isApproved ? "approveBody" : "rejectBody")}
				confirmLabel={t(isApproved ? "approve" : "reject")}
				onClose={() => setAsking(null)}
				onConfirm={() =>
					void send(
						`/campaigns/${campaign.id}/review`,
						{ lockNo: campaign.lockNo, isApproved, note: isApproved ? null : note.trim() },
						t(isApproved ? "approvedToast" : "rejectedToast"),
					).finally(() => setAsking(null))
				}
			/>
		</Section>
	);
}

/** 投稿は料理の名前で見分ける。選択すると、一般向けのサイトで投稿を表示する */
const PostLink = ({ id, label }: { id: string; label: string }) => (
	<a
		href={`${env.consumerUrl}/ja-JP/posts?ids=${id}`}
		target="_blank"
		rel="noreferrer"
		className="inline-flex min-h-tap items-center text-left font-medium text-link hover-fine:underline hover-fine:underline-offset-4">
		{label}
	</a>
);

function Settlement({ campaign, show }: { campaign: AdminCampaignDetail; show: (minor: number) => string }) {
	const t = useT(adsOpsMessages);
	const { date } = useAdsText();
	const { send, isBusy, error } = useOpsAdsSend();
	const [isAsking, setIsAsking] = useState(false);
	const { preview, status } = campaign;
	return (
		<Section
			title={t(status === "settled" ? "resultDone" : "result")}
			description={status === "settled" ? undefined : t("resultHint")}>
			<Figures>
				<Figure label={t("pool")} value={show(preview.poolMinor)} />
				<Figure label={t("distributed")} value={show(preview.distributedMinor)} />
				<Figure label={t("refund")} value={show(preview.refundMinor)} />
			</Figures>
			{preview.posts.length > 0 && (
				<Table
					caption={t("rewardList")}
					columns={[
						{
							key: "post",
							header: t("post"),
							isTitle: true,
							cell: ({ dishMediaId, dishName }) => <PostLink id={dishMediaId} label={dishName} />,
						},
						{
							key: "points",
							header: t("points"),
							align: "right",
							cell: ({ points }) => points.toLocaleString("ja-JP"),
						},
						{ key: "amount", header: t("amount"), align: "right", cell: ({ amountMinor }) => show(amountMinor) },
					]}
					rows={preview.posts}
					rowKey={(post) => post.dishMediaId}
				/>
			)}
			<FormError text={error} />
			{status === "settling" ? (
				<div>
					<Button variant="primary" onClick={() => setIsAsking(true)}>
						{t("settle")}
					</Button>
				</div>
			) : (
				status !== "settled" && (
					<p className="text-note text-ink-2">{t("settlesOn", { date: date(campaign.settlesOn) })}</p>
				)
			)}
			<ConfirmDialog
				isOpen={isAsking}
				isBusy={isBusy}
				isDanger={false}
				title={t("settleTitle")}
				body={t("settleBody", { reward: show(preview.distributedMinor), refund: show(preview.refundMinor) })}
				confirmLabel={t("settle")}
				onClose={() => setIsAsking(false)}
				onConfirm={() =>
					void send(`/campaigns/${campaign.id}/settle`, {}, t("settledToast")).finally(() => setIsAsking(false))
				}
			/>
		</Section>
	);
}

function Outcomes({ campaign }: { campaign: AdminCampaignDetail }) {
	const t = useT(adsOpsMessages);
	const { send, isBusy, error } = useOpsAdsSend();
	const [asking, setAsking] = useState<AdminOutcome | null>(null);
	const [isAll, setIsAll] = useState(false);
	const isSettled = campaign.status === "settled";
	// 新しいものから見る
	const sorted = [...campaign.outcomes].sort((a, b) => b.atMs - a.atMs);
	const rows = isAll ? sorted : sorted.slice(0, SHOWN);
	const path = ({ id }: AdminOutcome) => `/campaigns/${campaign.id}/outcomes/${id}`;
	const columns: Column<AdminOutcome>[] = [
		{ key: "at", header: t("at"), isTitle: true, cell: ({ atMs }) => moment.format(atMs) },
		{ key: "kind", header: t("kind"), cell: ({ kind }) => t(kind) },
		{
			key: "post",
			header: t("post"),
			cell: ({ dishMediaId, dishName }) => <PostLink id={dishMediaId} label={dishName} />,
		},
		{
			key: "state",
			header: t("state"),
			cell: ({ reason }) =>
				reason ? <span className="text-ink-2">{t(`reason_${reason}`)}</span> : <Badge tone="ok">{t("counted")}</Badge>,
		},
		{
			key: "action",
			header: "",
			cell: (outcome) =>
				outcome.reason === null ? (
					<Button variant="quiet" onClick={() => setAsking(outcome)}>
						{t("remove")}
					</Button>
				) : (
					outcome.isRemovedByOperator &&
					!isSettled && (
						<Button
							variant="quiet"
							isBusy={isBusy}
							onClick={() => void send(`${path(outcome)}/restore`, {}, t("restoredToast"))}>
							{t("restore")}
						</Button>
					)
				),
		},
	];
	return (
		<Section title={t("outcomes")} description={t("outcomesHint")}>
			<FormError text={error} />
			<Table
				caption={t("outcomes")}
				columns={columns}
				rows={rows}
				rowKey={(outcome) => outcome.id}
				empty={<p className="text-data text-ink-3">{t("outcomesNone")}</p>}
			/>
			{rows.length < sorted.length && (
				<Button className="self-start" onClick={() => setIsAll(true)}>
					{t("moreOutcomes", { n: sorted.length - rows.length })}
				</Button>
			)}
			<ConfirmDialog
				isOpen={asking !== null}
				isBusy={isBusy}
				title={t("removeTitle")}
				body={t(isSettled ? "removeSettledBody" : "removeBody")}
				confirmLabel={t("remove")}
				onClose={() => setAsking(null)}
				onConfirm={() =>
					asking && void send(`${path(asking)}/remove`, {}, t("removedToast")).finally(() => setAsking(null))
				}
			/>
		</Section>
	);
}
