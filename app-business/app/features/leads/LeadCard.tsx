import { LEAD_STATUSES, type LeadStatus, type LeadView } from "@shared/contracts/leads";
import { useId, useState } from "react";
import { useT } from "../../lib/i18n";
import { formatPhone } from "../../lib/phone";
import { Badge, Button, Facts, Field, Select, showToast, Textarea } from "../../ui";
import { useSettingsSend } from "../store-setup/api";
import { FormError } from "../store-setup/SettingsPage";
import { leadMessages, leadStatusNames } from "./messages";

const moment = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "medium", timeStyle: "short" });
const day = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "medium" });

/** 申込み 1 件。対応の状況とメモは、保存するまで画面の中だけで変わる */
export function LeadCard({ lead }: { lead: LeadView }) {
	const t = useT(leadMessages);
	const nameOf = useT(leadStatusNames);
	const headingId = useId();
	const { sendTo, isBusy } = useSettingsSend();
	const [status, setStatus] = useState<LeadStatus>(lead.status);
	const [note, setNote] = useState(lead.operatorNote ?? "");
	const [error, setError] = useState<string | null>(null);
	const isPurged = lead.email === null;
	const isChanged = status !== lead.status || note.trim() !== (lead.operatorNote ?? "");
	const send = async (body: object, done: string) => {
		setError(null);
		const result = await sendTo("PATCH", `/v1/admin/leads/${lead.id}`, body);
		if (result.ok) showToast({ message: done });
		else setError(result.error);
	};
	const row = (label: string, value: string | null) =>
		value ? [{ label, value: <span className="whitespace-pre-line [overflow-wrap:anywhere]">{value}</span> }] : [];
	return (
		<article
			aria-labelledby={headingId}
			className="flex flex-col gap-4 rounded-l border border-line-strong bg-surface p-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 id={headingId} className="text-section font-bold [overflow-wrap:anywhere]">
					{lead.storeName ?? t("unnamed")}
				</h2>
				<Badge tone={lead.status === "new" ? "warn" : undefined}>{nameOf(lead.status)}</Badge>
			</div>
			<Facts
				items={[
					...row(t("contact"), lead.contactName),
					...row(t("email"), lead.email),
					...row(t("phone"), lead.phone && formatPhone(lead.phone)),
					...row(t("message"), lead.message),
					...row(t("receivedAt"), moment.format(lead.receivedAtMs)),
					...row(t("repliedAt"), lead.firstRepliedAtMs ? moment.format(lead.firstRepliedAtMs) : t("notReplied")),
					...row(t("source"), [lead.referrerHost, ...Object.values(lead.utm)].filter(Boolean).join(" / ") || null),
					...row(t("purgeAt"), lead.purgeAfterMs && !isPurged ? day.format(lead.purgeAfterMs) : null),
				]}
			/>
			{isPurged ? (
				<p className="text-note text-ink-3">{t("purged")}</p>
			) : (
				<>
					<div className="flex flex-wrap gap-3">
						<a
							href={`mailto:${lead.email}`}
							className="inline-flex min-h-tap items-center rounded-m border border-line-input bg-surface px-4 font-bold hover-fine:bg-surface-2">
							{t("reply")}
						</a>
						{!lead.firstRepliedAtMs && lead.status !== "spam" && (
							<Button isBusy={isBusy} onClick={() => void send({ hasReplied: true }, t("repliedDone"))}>
								{t("replied")}
							</Button>
						)}
					</div>
					<Field label={t("status")}>
						<Select
							value={status}
							onChange={(value) => setStatus(value as LeadStatus)}
							options={LEAD_STATUSES.map((value) => ({ value, label: nameOf(value) }))}
						/>
					</Field>
					<Field label={t("note")} hint={t("noteHint")}>
						<Textarea rows={2} maxLength={4000} value={note} onChange={(event) => setNote(event.target.value)} />
					</Field>
					<FormError text={error} />
					<Button
						className="self-start"
						isBusy={isBusy}
						disabledReason={isChanged ? null : t("unchanged")}
						onClick={() => void send({ status, operatorNote: note.trim() || null }, t("saved"))}>
						{t("save")}
					</Button>
				</>
			)}
		</article>
	);
}
