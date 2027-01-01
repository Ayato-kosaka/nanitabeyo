import type { ImportJob, ImportJobDetail, ImportRevertPreview, ImportTarget } from "@shared/contracts/imports";
import { useState } from "react";
import { useLocale, useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatDateShort, formatTime, joinDateTime } from "../../../lib/time";
import {
	Badge,
	type BadgeTone,
	Button,
	ConfirmDialog,
	EmptyState,
	LinkButton,
	List,
	ListRow,
	Notice,
	Section,
	showToast,
} from "../../../ui";
import { useSettingsQuery, useStoreSend } from "../api";
import { dateOf } from "../dates";
import { FormError, Loaded } from "../SettingsPage";
import { keptLabelOf } from "./fieldLabels";
import { importMessages, statusMessages, targetMessages } from "./messages";

const POLL_MS = 1_500;
const TONES: Readonly<Record<ImportJob["status"], BadgeTone>> = {
	draft: "neutral",
	previewed: "neutral",
	running: "info",
	done: "ok",
	failed: "danger",
	reverted: "neutral",
};
const useDay = () => {
	const { store } = useStore();
	return (ms: number) => dateOf(new Date(ms).toISOString(), store.timeZone).replaceAll("-", "/");
};
const isUnfinished = ({ status }: ImportJob) => status === "draft" || status === "previewed";

/** 実行中・停止中の取り込み。画面を開き直しても、ここから続きが見える */
export function RunningJob({ job }: { job: ImportJob }) {
	const t = useT(importMessages);
	const nameOf = useT(targetMessages);
	const { store } = useStore();
	const { send, isBusy } = useStoreSend(store.id);
	const [error, setError] = useState<string | null>(null);
	const { done, total } = job.progress ?? { done: 0, total: 0 };
	const resume = async () => {
		setError(null);
		const result = await send("POST", `/imports/${job.id}/run`, { planKey: "resume", hasConfirmedRights: true });
		if (!result.ok) setError(result.error);
	};
	return (
		<Section title={job.isReverting ? t("revertingTitle") : t("runningTitle")}>
			<div className="flex max-w-[36rem] flex-col gap-2" aria-live="polite">
				<p className="text-body font-semibold">{nameOf(job.kind)}</p>
				<progress className="h-2 w-full accent-pick" max={Math.max(total, 1)} value={done} />
				<p className="text-note tabular-nums text-ink-3">{t("progress", { done, total })}</p>
				{job.status === "failed" ? (
					<Notice
						tone="danger"
						action={
							<Button isBusy={isBusy} onClick={() => void resume()}>
								{t("resume")}
							</Button>
						}>
						{t("failedStop")}
					</Notice>
				) : (
					<p className="text-note text-ink-3">{t("runningBody")}</p>
				)}
				<FormError text={error} />
			</div>
		</Section>
	);
}

const DESTINATIONS: Readonly<Record<ImportTarget, { to: string; label: "openGuests" | "openLedger" | "openMenus" }>> = {
	guests: { to: "guests", label: "openGuests" },
	past_reservations: { to: "guests", label: "openGuests" },
	future_reservations: { to: "ledger", label: "openLedger" },
	menus: { to: "menus", label: "openMenus" },
};

/** 今回登録した取り込みの結果 */
export function JobResult({ id }: { id: string }) {
	const t = useT(importMessages);
	const { store } = useStore();
	const job = useSettingsQuery<ImportJobDetail>(store.id, `/imports/${id}`);
	if (job.data?.status !== "done") return null;
	const { summary, failedRows, failures, unpublishedItems, keptRows, kept, kind } = job.data;
	const { to, label } = DESTINATIONS[kind];
	return (
		<div className="flex flex-col gap-3 pb-8">
			<Notice
				tone="ok"
				title={t("finished")}
				action={<LinkButton to={`/app/${store.id}/${to}`}>{t(label)}</LinkButton>}>
				{summary && <p>{t("resultCounts", { ...countsOf(summary) })}</p>}
			</Notice>
			{unpublishedItems > 0 && <Notice tone="warn">{t("unpublishedItems", { count: unpublishedItems })}</Notice>}
			{keptRows > 0 && (
				<Notice tone="warn" title={t("keptRows", { count: keptRows })}>
					<ul className="flex flex-col gap-0.5">
						{kept.map((row) => (
							<KeptRow key={row.rowNo} kind={kind} row={row} />
						))}
					</ul>
				</Notice>
			)}
			{failedRows > 0 && (
				<Notice tone="danger" title={t("failedRows", { count: failedRows })}>
					<p>
						{t("failureList")}: {failures.map(({ rowNo }) => t("rowNo", { no: rowNo })).join("、")}
					</p>
				</Notice>
			)}
		</div>
	);
}
/** 店舗の変更を残した予約。どの予約の、どの項目を更新しなかったか */
function KeptRow({ kind, row }: { kind: ImportTarget; row: ImportJobDetail["kept"][number] }) {
	const t = useT(importMessages);
	const locale = useLocale();
	const { store } = useStore();
	const when = joinDateTime(
		formatDateShort(row.serviceDate, locale),
		formatTime(row.startMs, store.timeZone, store.dayEndHour),
	);
	const labels = row.fields.flatMap((field) => (field === "guestId" ? t("keptGuest") : keptLabelOf(kind, field)) ?? []);
	return (
		<li className="break-words">
			{t("rowNo", { no: row.rowNo })} {row.guestName || t("noName")} {when}: {[...new Set(labels)].join("、")}
		</li>
	);
}
const countsOf = ({ create, updated, skip }: NonNullable<ImportJob["summary"]>) => ({ create, updated, skip });

export function ImportHistory({ jobs }: { jobs: readonly ImportJob[] }) {
	const t = useT(importMessages);
	const nameOf = useT(targetMessages);
	const statusOf = useT(statusMessages);
	const day = useDay();
	const { store } = useStore();
	const { send, isBusy } = useStoreSend(store.id);
	const [reverting, setReverting] = useState<ImportJob | null>(null);
	const listed = jobs.filter(({ status }) => status !== "running" && status !== "failed");
	const discard = async (id: string) => {
		const result = await send("DELETE", `/imports/${id}`);
		showToast(result.ok ? { message: t("discarded") } : { message: result.error ?? "", tone: "failed" });
	};
	return (
		<Section title={t("history")}>
			{listed.length === 0 ? (
				<EmptyState title={t("historyEmpty")} body={t("historyEmptyBody")} />
			) : (
				<List label={t("history")}>
					{listed.map((job) => {
						const canRevert = job.revertUntilMs !== null;
						return (
							<ListRow
								key={job.id}
								title={
									<span className="flex flex-wrap items-center gap-2">
										{nameOf(job.kind)}
										<Badge tone={TONES[job.status]}>{statusOf(job.status)}</Badge>
									</span>
								}
								description={
									<span className="flex flex-col">
										<span className="break-all">
											{[day(job.finishedMs ?? job.createdMs), job.fileName].filter(Boolean).join("・")}
										</span>
										{job.summary && !isUnfinished(job) && (
											<span>{t("resultCounts", { ...countsOf(job.summary) })}</span>
										)}
										{canRevert && <span>{t("untilRevert", { date: day(job.revertUntilMs!) })}</span>}
									</span>
								}
								trailing={
									canRevert ? (
										<Button onClick={() => setReverting(job)}>{t("revert")}</Button>
									) : isUnfinished(job) ? (
										<Button variant="quiet" isBusy={isBusy} onClick={() => void discard(job.id)}>
											{t("discard")}
										</Button>
									) : undefined
								}
							/>
						);
					})}
				</List>
			)}
			{reverting && <RevertDialog job={reverting} onClose={() => setReverting(null)} />}
		</Section>
	);
}

function RevertDialog({ job, onClose }: { job: ImportJob; onClose: () => void }) {
	const t = useT(importMessages);
	const { store } = useStore();
	const { send, isBusy } = useStoreSend(store.id);
	const [error, setError] = useState<string | null>(null);
	const plan = useSettingsQuery<ImportRevertPreview>(store.id, `/imports/${job.id}/revert`);
	const confirm = async () => {
		const result = await send("POST", `/imports/${job.id}/revert`);
		if (result.ok) onClose();
		else setError(result.error);
	};
	return (
		<ConfirmDialog
			isOpen
			onClose={onClose}
			onConfirm={() => void confirm()}
			isBusy={isBusy || plan.isPending}
			title={t("revertTitle")}
			confirmLabel={t("revert")}
			body={
				<div className="flex flex-col gap-1">
					<FormError text={error} />
					<Loaded query={plan}>
						{({ remove, restore, keepEdited, keepInUse }) => (
							<>
								{remove > 0 && <p>{t("revertRemove", { count: remove })}</p>}
								{restore > 0 && <p>{t("revertRestore", { count: restore })}</p>}
								{keepEdited > 0 && <p>{t("revertKeepEdited", { count: keepEdited })}</p>}
								{keepInUse > 0 && <p>{t("revertKeepInUse", { count: keepInUse })}</p>}
								{remove + restore === 0 && <p>{t("revertNothing")}</p>}
							</>
						)}
					</Loaded>
				</div>
			}
		/>
	);
}

export const pollFor = (jobs: readonly ImportJob[] | undefined) =>
	jobs?.some(({ status }) => status === "running") ? POLL_MS : undefined;
