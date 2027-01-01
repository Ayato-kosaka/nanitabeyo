import type { OpsContentReport, OpsReportReason, OpsStoreReport } from "@shared/contracts/ops";
import { useState, type ReactNode } from "react";
import { useT } from "../../../lib/i18n";
import { formatDate } from "../../../lib/time";
import { Badge, Button, Facts, Field, showToast, Textarea, TextLink } from "../../../ui";
import { flagReasonMessages, voiceMessages } from "../../voices/messages";
import { useSettingsSend } from "../api";
import { dateOf } from "../dates";
import { FormError } from "../SettingsPage";
import { OpenLink } from "./ContentPages";
import { opsMessages } from "./messages";
import { showTaken, useHandledFact, waitedText } from "./parts";
import { ReasonDialog } from "./ReasonDialog";
import { contentMessages } from "./reviewMessages";

const dayOf = (ms: number) => formatDate(dateOf(new Date(ms).toISOString(), "Asia/Tokyo"));
const isoOf = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

/** `shownStatus` は、通報だけに渡す。画面が表示していた状態と異なる場合に、先に対応した担当者がいると分かる */
function useDecision(path: string, shownStatus?: OpsContentReport["status"]) {
	const ops = useT(opsMessages);
	const { sendTo, isBusy } = useSettingsSend();
	const [note, setNote] = useState("");
	const [error, setError] = useState<string | null>(null);
	const decide = async (decision: string, message: string, reason = note.trim()) => {
		setError(null);
		const body = { decision, status: shownStatus, note: reason || undefined };
		const result = await sendTo("POST", `/v1/admin/${path}/decision`, body);
		if (result.ok) showToast({ message });
		else if (!showTaken(result.code, ops)) setError(result.error);
	};
	return { decide, isBusy, note, setNote, error };
}

/** 確認の依頼と対応のメモは、改行でつないで保存されている */
const noteFact = (label: string, note: string) => ({
	label,
	value: <span className="whitespace-pre-line [overflow-wrap:anywhere]">{note}</span>,
});

function CardHead({ title, status, waiting }: { title: string; status?: ReactNode; waiting: string | null }) {
	return (
		<div className="flex flex-wrap items-center justify-between gap-2">
			<h2 className="text-section font-bold [overflow-wrap:anywhere]">{title}</h2>
			<div className="flex items-center gap-2">
				{status}
				{waiting && <span className="text-note font-semibold">{waiting}</span>}
			</div>
		</div>
	);
}
function Decision({
	form,
	saved,
	children,
}: {
	form: ReturnType<typeof useDecision>;
	saved: string | null;
	children: ReactNode;
}) {
	const t = useT(contentMessages);
	return (
		<div className="flex flex-col gap-4 border-t border-line pt-4">
			<FormError text={form.error} />
			{saved && <Facts items={[noteFact(t("note"), saved)]} />}
			<Field label={t("note")} hint={t("noteHint")} showOptional>
				<Textarea rows={2} value={form.note} maxLength={500} onChange={(event) => form.setNote(event.target.value)} />
			</Field>
			<div className="flex flex-wrap gap-2">{children}</div>
		</div>
	);
}

/** 口コミ・投稿・コメントへの通報 1 件。中身を読んで、掲載を継続するか、責任者に回すか、コメントを削除するかを決める */
export function ContentReportCard({ item }: { item: OpsContentReport }) {
	const t = useT(contentMessages);
	const ops = useT(opsMessages);
	const reason = useT(flagReasonMessages);
	const form = useDecision(`content-reports/${item.id}`, item.status);
	const handled = useHandledFact();
	const [isRemoving, setIsRemoving] = useState(false);
	const isOpen = item.status === "pending" || item.status === "reviewing";
	const isComment = item.kind === "comment";
	return (
		<>
			<CardHead
				title={`${t(item.isStoreReply ? "storeReply" : item.kind)}・${item.restaurantName ?? t("restaurant")}`}
				waiting={isOpen ? ops("waited", { text: waitedText(new Date(item.createdMs).toISOString(), ops) }) : null}
				status={
					<>
						{item.isRemoved && <Badge>{t("removed")}</Badge>}
						{item.status === "reviewing" && <Badge tone="warn">{t("reviewing")}</Badge>}
						{!isOpen && <Badge>{t(item.status === "rejected" ? "kept" : "actioned")}</Badge>}
					</>
				}
			/>
			<div className="flex flex-col gap-3 rounded-m bg-surface-2 p-3.5">
				{item.thumbnailUrl && (
					<img
						src={item.thumbnailUrl}
						alt={t("photoAlt")}
						loading="lazy"
						className="max-h-64 max-w-full self-start rounded-s object-contain"
					/>
				)}
				{item.rating !== null && (
					<p className="text-note font-semibold">{`${t("rating")} ${t("ratingValue", { n: item.rating })}`}</p>
				)}
				{(item.comment || !item.thumbnailUrl) && (
					<p className="text-body whitespace-pre-line [overflow-wrap:anywhere]">{item.comment ?? t("noText")}</p>
				)}
				{item.url && <OpenLink url={item.url} label="openPost" />}
			</div>
			<Facts
				items={[
					{ label: t("reason"), value: `${reason(item.reason)}（${t(item.isFromStore ? "fromStore" : "fromUser")}）` },
					...(item.detail
						? [
								{
									label: t("detail"),
									value: <span className="whitespace-pre-line [overflow-wrap:anywhere]">{item.detail}</span>,
								},
							]
						: []),
					{ label: t("received"), value: dayOf(item.createdMs) },
					...handled(item.resolvedByName, isoOf(item.resolvedMs)),
					...(!isOpen && item.note ? [noteFact(t("note"), item.note)] : []),
				]}
			/>
			{isOpen && (
				<Decision form={form} saved={item.note}>
					{isComment && item.isRemoved ? (
						// 同じコメントへの別の通報。掲載の継続も削除も選択できないため、完了だけを行う
						<Button
							isBusy={form.isBusy}
							onClick={() => void form.decide("remove", t("saved"), form.note.trim() || t("removedBefore"))}>
							{t("markActioned")}
						</Button>
					) : (
						<>
							<Button isBusy={form.isBusy} onClick={() => void form.decide("keep", t("saved"))}>
								{t("keep")}
							</Button>
							{item.status === "pending" && (
								<Button isBusy={form.isBusy} onClick={() => void form.decide("escalate", t("escalated"))}>
									{t("escalate")}
								</Button>
							)}
							{isComment && (
								<Button onClick={() => setIsRemoving(true)}>{t(item.isStoreReply ? "removeReply" : "remove")}</Button>
							)}
						</>
					)}
				</Decision>
			)}
			{isOpen && isRemoving && (
				<ReasonDialog
					title={t(item.isStoreReply ? "removeReplyTitle" : "removeTitle")}
					body={
						<>
							<p className="rounded-m bg-surface-2 p-3.5 text-body whitespace-pre-line">
								{item.comment ?? t("noText")}
							</p>
							<p className="text-body text-ink-2">{t(item.isStoreReply ? "removeReplyBody" : "removeBody")}</p>
						</>
					}
					label={t(item.isStoreReply ? "stopReason" : "removeReason")}
					hint={t(item.isStoreReply ? "removeReplyHint" : "removeReasonHint")}
					confirmLabel={t(item.isStoreReply ? "removeReply" : "remove")}
					maxLength={500}
					// 店舗の返信では、店舗に表示しないメモを、通知の理由に引き継がない
					initial={item.isStoreReply ? "" : form.note}
					isBusy={form.isBusy}
					error={form.error}
					onConfirm={(reason) =>
						void form.decide("remove", t(item.isStoreReply ? "replyRemoved" : "commentRemoved"), reason)
					}
					onClose={() => setIsRemoving(false)}
				/>
			)}
		</>
	);
}

/** お客様から届いた店舗情報の誤りの報告 1 件。店舗の回答と見比べて決める */
export function StoreReportCard({ item }: { item: OpsStoreReport }) {
	const t = useT(contentMessages);
	const ops = useT(opsMessages);
	const voice = useT(voiceMessages);
	const form = useDecision(`store-reports/${item.id}`);
	const handled = useHandledFact();
	const isOpen = item.status === "pending";
	return (
		<>
			<CardHead
				title={item.storeName}
				waiting={isOpen ? ops("waited", { text: waitedText(new Date(item.createdMs).toISOString(), ops) }) : null}
				status={
					<>
						{item.isShownClosed && <Badge>{t("shownClosed")}</Badge>}
						{!isOpen && <Badge>{t(item.status === "actioned" ? "actioned" : "rejected")}</Badge>}
					</>
				}
			/>
			{item.reason && <WhyOperator item={item} reason={item.reason} />}
			<Facts
				items={[
					{ label: t("kind"), value: voice(`field_${item.field}`) },
					...(item.currentValue ? [{ label: t("current"), value: item.currentValue }] : []),
					{
						label: t("proposed"),
						value: (
							<span className="whitespace-pre-line [overflow-wrap:anywhere]">
								{item.proposedValue ?? t(item.field === "closed" ? "closed" : "noProposal")}
							</span>
						),
					},
					...(item.storeAnswer
						? [{ label: t("answer"), value: t(item.storeAnswer) }]
						: item.reason === "reported_again"
							? [{ label: t("answer"), value: t("notYetAnswered") }]
							: []),
					...(item.storeAnswerValue ? [{ label: t("storeName"), value: item.storeAnswerValue }] : []),
					...(item.previousStatus
						? [{ label: t("history"), value: t("reportedAgain", { result: t(item.previousStatus) }) }]
						: []),
					{ label: t("received"), value: dayOf(item.createdMs) },
					...handled(item.resolvedByName, isoOf(item.resolvedMs)),
					...(!isOpen && item.note ? [noteFact(t("note"), item.note)] : []),
				]}
			/>
			{isOpen && !item.isRequested && (
				<Decision form={form} saved={item.note}>
					<Button isBusy={form.isBusy} onClick={() => void form.decide("actioned", t("saved"))}>
						{t("markActioned")}
					</Button>
					<Button isBusy={form.isBusy} onClick={() => void form.decide("rejected", t("saved"))}>
						{t("markRejected")}
					</Button>
				</Decision>
			)}
		</>
	);
}

/** 運営が対応する理由。店名と閉店の承認は「店舗の申請」で行うため、申請が未処理の間は、この画面に操作を置かない */
function WhyOperator({ item, reason }: { item: OpsStoreReport; reason: OpsReportReason }) {
	const t = useT(contentMessages);
	const why = {
		no_store: t("why_no_store"),
		store_accepted: t(item.field === "name" ? "why_accepted_name" : "why_accepted_closed"),
		reported_again: t("why_reported_again"),
		no_answer: t("why_no_answer"),
		store_closed: t(item.isShownClosed ? "why_store_closed" : "why_store_ended"),
	}[reason];
	return (
		<div className="flex flex-col items-start gap-2">
			<p className="text-body">
				{why}
				{reason === "store_accepted" && t(item.isRequested ? "requested" : "notRequested")}
			</p>
			{item.isRequested && <TextLink to="/ops/reviews">{t("openRequests")}</TextLink>}
		</div>
	);
}
