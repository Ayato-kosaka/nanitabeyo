import type { ReportAnswer, StoreReport } from "@shared/contracts/voices";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, ConfirmDialog, EmptyState, ErrorState, LinkButton, Section, showToast, SkeletonRows } from "../../ui";
import { voiceMessages } from "./messages";
import { useDay, useReports, useVoiceActions } from "./useVoices";

/** 店舗情報の修正依頼。未回答を期限の近い順に、回答済みを下に */
export function Reports() {
	const t = useT(voiceMessages);
	const reports = useReports();
	if (reports.error && !reports.data)
		return <ErrorState error={reports.error} onRetry={() => void reports.refetch()} />;
	if (!reports.data) return <SkeletonRows />;
	const waiting = reports.data.reports.filter((report) => report.answer === null);
	const answered = reports.data.reports.filter((report) => report.answer !== null);
	return (
		<div className="flex max-w-[860px] flex-col gap-4">
			{waiting.length === 0 ? (
				<EmptyState title={t("reportsEmptyTitle")} body={t("reportsEmptyBody")} />
			) : (
				<>
					<p className="text-body text-ink-3">{t("reportsNote")}</p>
					<ul className="divide-y divide-line border-y border-line">
						{waiting.map((report) => (
							<Waiting key={report.id} report={report} />
						))}
					</ul>
				</>
			)}
			{answered.length > 0 && (
				<Section title={t("answeredTitle")}>
					<ul className="divide-y divide-line border-y border-line">
						{answered.map((report) => (
							<Answered key={report.id} report={report} />
						))}
					</ul>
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
		</dl>
	);
}

function Waiting({ report }: { report: StoreReport }) {
	const t = useT(voiceMessages);
	const day = useDay();
	const { store } = useStore();
	const { send, isBusy } = useVoiceActions();
	const [isConfirming, setIsConfirming] = useState(false);
	const isClosed = report.field === "closed";
	const answer = async (value: ReportAnswer) => {
		setIsConfirming(false);
		if ((await send("POST", `/voices/reports/${report.id}/answer`, { answer: value })).ok)
			showToast({ message: t("answered") });
	};
	const root = `/app/${store.id}/page`;
	return (
		<li className="flex flex-col gap-3 py-4">
			<div className="flex flex-col gap-1.5">
				<h3 className="text-section font-bold">{t(`field_${report.field}`)}</h3>
				<Values report={report} />
				<p className="flex flex-wrap gap-x-3 text-note text-ink-3">
					<span>{t("received", { date: day(report.createdMs) })}</span>
					<span className="font-semibold text-warn">
						{report.answerByMs < Date.now() ? t("overdue") : t("deadline", { date: day(report.answerByMs) })}
					</span>
				</p>
			</div>
			<div className="flex flex-wrap gap-2">
				{report.field === "name" && <LinkButton to={`${root}/basic`}>{t("toBasic")}</LinkButton>}
				{report.field === "opening_hours" && <LinkButton to={`${root}/hours`}>{t("toHours")}</LinkButton>}
				<Button isBusy={isBusy} onClick={() => (isClosed ? setIsConfirming(true) : void answer("accepted"))}>
					{t(isClosed ? "closedAccepted" : "accepted")}
				</Button>
				<Button isBusy={isBusy} onClick={() => void answer("disputed")}>
					{t(isClosed ? "closedDisputed" : "disputed")}
				</Button>
			</div>
			<ConfirmDialog
				isOpen={isConfirming}
				onClose={() => setIsConfirming(false)}
				onConfirm={() => void answer("accepted")}
				title={t("closedConfirmTitle")}
				body={t("closedConfirmBody")}
				confirmLabel={t("closedAccepted")}
			/>
		</li>
	);
}

function Answered({ report }: { report: StoreReport }) {
	const t = useT(voiceMessages);
	const day = useDay();
	const { answer } = report;
	if (!answer) return null;
	const what = t(report.field === "closed" ? `closedAnswer_${answer}` : `answer_${answer}`);
	return (
		<li className="flex flex-col gap-1 py-3">
			<h3 className="text-body font-semibold">{t(`field_${report.field}`)}</h3>
			<Values report={report} />
			<p className="text-note text-ink-3">
				{report.answeredMs === null ? what : t("answeredOn", { date: day(report.answeredMs), what })}
			</p>
		</li>
	);
}
