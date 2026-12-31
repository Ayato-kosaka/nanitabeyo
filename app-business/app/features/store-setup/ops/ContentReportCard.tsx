import type { OpsContentReport, OpsStoreReport } from "@shared/contracts/ops";
import { useState, type ReactNode } from "react";
import { useT } from "../../../lib/i18n";
import { formatDate } from "../../../lib/time";
import { Badge, Button, Facts, Field, showToast, Textarea } from "../../../ui";
import { flagReasonMessages, voiceMessages } from "../../voices/messages";
import { useSettingsSend } from "../api";
import { dateOf } from "../dates";
import { FormError } from "../SettingsPage";
import { opsMessages } from "./messages";
import { waitedText } from "./parts";
import { contentMessages } from "./reviewMessages";

const dayOf = (ms: number) => formatDate(dateOf(new Date(ms).toISOString(), "Asia/Tokyo"));
const link = "self-start text-body font-medium text-link hover-fine:underline hover-fine:underline-offset-4";

function useDecision(path: string) {
	const { sendTo, isBusy } = useSettingsSend();
	const [note, setNote] = useState("");
	const [error, setError] = useState<string | null>(null);
	const decide = async (decision: string, message: string) => {
		setError(null);
		const result = await sendTo("POST", `/v1/admin/${path}/decision`, { decision, note: note.trim() || undefined });
		if (result.ok) showToast({ message });
		else setError(result.error);
	};
	return { decide, isBusy, note, setNote, error };
}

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
			{saved && <Facts items={[{ label: t("note"), value: <span className="whitespace-pre-line">{saved}</span> }]} />}
			<Field label={t("note")} hint={t("noteHint")} showOptional>
				<Textarea rows={2} value={form.note} maxLength={500} onChange={(event) => form.setNote(event.target.value)} />
			</Field>
			<div className="flex flex-wrap gap-2">{children}</div>
		</div>
	);
}

/** 口コミ・投稿への通報 1 件。中身を読んで、掲載を継続するか、責任者に回すかを決める */
export function ContentReportCard({ item }: { item: OpsContentReport }) {
	const t = useT(contentMessages);
	const ops = useT(opsMessages);
	const reason = useT(flagReasonMessages);
	const form = useDecision(`content-reports/${item.id}`);
	const isOpen = item.status === "pending" || item.status === "reviewing";
	return (
		<>
			<CardHead
				title={`${t(item.kind)}・${item.restaurantName ?? t("restaurant")}`}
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
				{item.url && (
					<a href={item.url} target="_blank" rel="noreferrer" className={link}>
						{t("openPost")}
					</a>
				)}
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
					...(!isOpen && item.note ? [{ label: t("note"), value: item.note }] : []),
				]}
			/>
			{isOpen && (
				<Decision form={form} saved={item.note}>
					<Button isBusy={form.isBusy} onClick={() => void form.decide("keep", t("saved"))}>
						{t("keep")}
					</Button>
					{item.status === "pending" && (
						<Button isBusy={form.isBusy} onClick={() => void form.decide("escalate", t("escalated"))}>
							{t("escalate")}
						</Button>
					)}
				</Decision>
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
	const isOpen = item.status === "pending";
	const answer = t(item.storeAnswer ?? "noAnswer");
	return (
		<>
			<CardHead
				title={item.storeName}
				waiting={isOpen ? ops("waited", { text: waitedText(new Date(item.createdMs).toISOString(), ops) }) : null}
				status={!isOpen && <Badge>{t(item.status === "actioned" ? "actioned" : "rejected")}</Badge>}
			/>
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
					{ label: t("answer"), value: item.storeAnswerValue ? `${answer}（${item.storeAnswerValue}）` : answer },
					{ label: t("received"), value: dayOf(item.createdMs) },
					...(!isOpen && item.note ? [{ label: t("note"), value: item.note }] : []),
				]}
			/>
			{isOpen && (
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
