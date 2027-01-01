import { REPORT_NAME_MAX, type ReportAnswer, type StoreReport } from "@shared/contracts/voices";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import {
	Button,
	ConfirmDialog,
	Dialog,
	EmptyState,
	ErrorState,
	Field,
	Input,
	LinkButton,
	List,
	Section,
	showToast,
	SkeletonRows,
	TextLink,
} from "../../ui";
import { voiceMessages } from "./messages";
import { DISPUTED_DAYS, groupReports, isReportedAgain, isReviewed, REPORT_PATHS } from "./reportState";
import { useDay, useReports, useVoiceActions } from "./useVoices";

/** 店舗情報の修正依頼。未回答を期限の近い順に、回答済みと、運営が先に完了にしたものを下に */
export function Reports() {
	const t = useT(voiceMessages);
	const reports = useReports();
	if (reports.error && !reports.data)
		return <ErrorState error={reports.error} onRetry={() => void reports.refetch()} />;
	if (!reports.data) return <SkeletonRows />;
	const all = reports.data.reports;
	const { waiting, answered, settled } = groupReports(all);
	return (
		<div className="flex flex-col gap-4">
			{waiting.length === 0 ? (
				<EmptyState title={t("reportsEmptyTitle")} body={t("reportsEmptyBody")} />
			) : (
				<>
					<p className="text-body text-ink-3">{t("reportsNote")}</p>
					<List>
						{waiting.map((report) => (
							<Waiting key={report.id} report={report} isAgain={isReportedAgain(report, all)} />
						))}
					</List>
				</>
			)}
			{answered.length > 0 && (
				<Section title={t("answeredTitle")}>
					<List>
						{answered.map((report) => (
							<Answered key={report.id} report={report} />
						))}
					</List>
				</Section>
			)}
			{settled.length > 0 && (
				<Section title={t("settledTitle")} description={t("settledBody")}>
					<List>
						{settled.map((report) => (
							<li key={report.id} className="flex flex-col gap-1 py-3">
								<h3 className="text-body font-semibold">{t(`field_${report.field}`)}</h3>
								<Values report={report} />
								<p className="text-note text-ink-3">
									{t(report.status === "actioned" ? "settled_actioned" : "settled_rejected")}
								</p>
							</li>
						))}
					</List>
				</Section>
			)}
		</div>
	);
}

function Values({ report }: { report: StoreReport }) {
	const t = useT(voiceMessages);
	if (report.field === "closed" && !report.proposedValue) return <p className="text-body">{t("closedBody")}</p>;
	return (
		<dl className="flex flex-col gap-1.5 text-body">
			<div>
				<dt className="text-note text-ink-3">{t("proposed")}</dt>
				<dd className="[overflow-wrap:anywhere] whitespace-pre-line">{report.proposedValue ?? t("noProposal")}</dd>
			</div>
			{report.currentValue && (
				<div>
					<dt className="text-note text-ink-3">{t("current")}</dt>
					<dd className="[overflow-wrap:anywhere]">{report.currentValue}</dd>
				</div>
			)}
			{report.answeredName && (
				<div>
					<dt className="text-note text-ink-3">{t("requestedName")}</dt>
					<dd className="[overflow-wrap:anywhere]">{report.answeredName}</dd>
				</div>
			)}
		</dl>
	);
}

function Waiting({ report, isAgain }: { report: StoreReport; isAgain: boolean }) {
	const t = useT(voiceMessages);
	const day = useDay();
	const { store, can } = useStore();
	const { send, isBusy } = useVoiceActions();
	const [asking, setAsking] = useState<ReportAnswer | null>(null);
	const { field, proposedValue } = report;
	const isClosed = field === "closed";
	// メニューとコースの変更は、店舗情報とは別の権限で行う
	const canOpen = (field !== "menu" && field !== "course") || can("menu:write");
	const answer = async (value: ReportAnswer, name?: string) => {
		const body = { answer: value, ...(name && { name }) };
		const { ok } = await send("POST", `/voices/reports/${report.id}/answer`, body);
		setAsking(null);
		if (ok) showToast({ message: t(value === "accepted" && isReviewed(field) ? "answeredReview" : "answered") });
	};
	return (
		<li className="flex flex-col gap-3 py-4">
			<div className="flex flex-col gap-1.5">
				<h3 className="text-section font-bold">{t(`field_${field}`)}</h3>
				<Values report={report} />
				<p className="flex flex-wrap gap-x-3 text-note text-ink-3">
					<span>{t("received", { date: day(report.createdMs) })}</span>
					<span className="font-semibold text-warn">
						{report.answerByMs < Date.now() ? t("overdue") : t("deadline", { date: day(report.answerByMs) })}
					</span>
				</p>
				{isAgain && <p className="max-w-[60ch] text-note text-ink-2">{t("reportedAgain")}</p>}
				<p className="max-w-[60ch] text-note text-ink-2">{t(`before_${field}`)}</p>
			</div>
			<div className="flex flex-wrap gap-2">
				{canOpen && <LinkButton to={`/app/${store.id}/${REPORT_PATHS[field]}`}>{t(`to_${field}`)}</LinkButton>}
				<Button
					isBusy={isBusy && asking === null}
					onClick={() => (isReviewed(field) ? setAsking("accepted") : void answer("accepted"))}>
					{t(isClosed ? "closedAccepted" : "accepted")}
				</Button>
				<Button onClick={() => setAsking("disputed")}>{t(isClosed ? "closedDisputed" : "disputed")}</Button>
			</div>
			<ConfirmDialog
				isOpen={asking === "accepted" && isClosed}
				onClose={() => setAsking(null)}
				onConfirm={() => void answer("accepted")}
				title={t("closedConfirmTitle")}
				body={t("closedConfirmBody")}
				confirmLabel={t("closedAccepted")}
				isBusy={isBusy}
			/>
			<ConfirmDialog
				isOpen={asking === "accepted" && field === "name" && proposedValue !== null}
				onClose={() => setAsking(null)}
				onConfirm={() => void answer("accepted")}
				title={t("nameConfirmTitle")}
				body={t("nameConfirmBody", { name: proposedValue ?? "" })}
				confirmLabel={t("nameSend")}
				isDanger={false}
				isBusy={isBusy}
			/>
			{asking === "accepted" && field === "name" && proposedValue === null && (
				<NameDialog
					current={report.currentValue}
					isBusy={isBusy}
					onClose={() => setAsking(null)}
					onSend={(name) => void answer("accepted", name)}
				/>
			)}
			<ConfirmDialog
				isOpen={asking === "disputed"}
				onClose={() => setAsking(null)}
				onConfirm={() => void answer("disputed")}
				title={t(isClosed ? "closedDisputedTitle" : "disputedTitle")}
				body={t("disputedBody", { n: DISPUTED_DAYS })}
				confirmLabel={t("disputedSend")}
				isPlain
				isBusy={isBusy}
			/>
		</li>
	);
}

/** お客様が正しい店舗名を書いていない報告を認める場合に、店舗が正しい店舗名を入力する */
function NameDialog({
	current,
	isBusy,
	onClose,
	onSend,
}: {
	current: string | null;
	isBusy: boolean;
	onClose: () => void;
	onSend: (name: string) => void;
}) {
	const t = useT(voiceMessages);
	const [name, setName] = useState("");
	const [hasTried, setHasTried] = useState(false);
	const problem = name.trim() === "" ? t("nameRequired") : name.trim() === current ? t("nameSame") : null;
	const submit = () => (problem ? setHasTried(true) : onSend(name.trim()));
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("nameTitle")}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={submit}>
					{t("nameSend")}
				</Button>
			}>
			<div className="flex flex-col gap-3">
				<p className="text-body text-ink-2">{t("nameBody")}</p>
				<Field label={t("nameLabel")} error={hasTried ? problem : null}>
					<Input
						value={name}
						maxLength={REPORT_NAME_MAX}
						autoComplete="off"
						onChange={(event) => setName(event.target.value)}
						onKeyDown={(event) => event.key === "Enter" && !event.nativeEvent.isComposing && submit()}
					/>
				</Field>
			</div>
		</Dialog>
	);
}

function Answered({ report }: { report: StoreReport }) {
	const t = useT(voiceMessages);
	const day = useDay();
	const { store } = useStore();
	const { answer, field, status } = report;
	if (!answer) return null;
	const what = t(field === "closed" ? `closedAnswer_${answer}` : `answer_${answer}`);
	const isRequest = answer === "accepted" && isReviewed(field);
	return (
		<li className="flex flex-col gap-1 py-3">
			<h3 className="text-body font-semibold">{t(`field_${field}`)}</h3>
			<Values report={report} />
			<p className="text-note text-ink-3">
				{report.answeredMs === null ? what : t("answeredOn", { date: day(report.answeredMs), what })}
			</p>
			{isRequest && (
				<p className="flex flex-wrap items-center gap-x-3 text-note text-ink-2">
					{t(`review_${status}`)}
					<TextLink to={`/app/${store.id}/page`}>{t("toRequests")}</TextLink>
				</p>
			)}
		</li>
	);
}
