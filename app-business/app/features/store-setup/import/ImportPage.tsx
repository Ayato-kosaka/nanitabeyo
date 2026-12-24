import type { RowEdits } from "@shared/domain/import";
import {
	IMPORT_FILE_TYPE,
	type ImportContext,
	type ImportJob,
	type ImportJobDetail,
	type ImportPreview,
	type ImportTarget,
} from "@shared/contracts/imports";
import { useEffect, useMemo, useRef, useState } from "react";
import { useBlocker } from "react-router";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { Button, ConfirmDialog, EmptyState } from "../../../ui";
import { useSettingsQuery, useStoreSend } from "../api";
import { failures } from "../messages";
import { Loaded } from "../SettingsPage";
import { ColumnsStep } from "./ColumnsStep";
import { ConfirmStep, type Choices, type RestAnswer } from "./ConfirmStep";
import { FixStep } from "./FixStep";
import { ImportHistory, JobResult, pollFor, RunningJob } from "./ImportJobs";
import { importMessages, problemMessages } from "./messages";
import { ImportReader } from "./reader";
import { SourcePicker } from "./SourcePicker";
import type { Answers, CheckedFile, FileReading, ImportColumn, ImportSource, OpenedFile } from "./tasks";

const UPLOAD_TIMEOUT_MS = 180_000;
const STEPS = ["columns", "fix", "confirm"] as const;
type Step = (typeof STEPS)[number];
type Draft = {
	source: ImportSource;
	reading: FileReading;
	file: OpenedFile;
	columns: readonly ImportColumn[];
	edits: RowEdits;
	answers: Answers;
	step: Step;
};

export function ImportPage() {
	const { store } = useStore();
	const context = useSettingsQuery<ImportContext>(store.id, "/imports/context");
	const [isRunning, setIsRunning] = useState(false);
	const jobs = useSettingsQuery<ImportJob[]>(store.id, "/imports", { refetchMs: isRunning ? 1_500 : undefined });
	const t = useT(importMessages);
	const poll = pollFor(jobs.data) !== undefined;
	if (poll !== isRunning) setIsRunning(poll);
	return (
		<Loaded query={context}>
			{(data) =>
				data.isPractice ? (
					<EmptyState title={t("practiceTitle")} body={t("practice")} />
				) : (
					<Loaded query={jobs}>{(list) => <Importer context={data} jobs={list} />}</Loaded>
				)
			}
		</Loaded>
	);
}

function Importer({ context, jobs }: { context: ImportContext; jobs: readonly ImportJob[] }) {
	const t = useT(importMessages);
	const problemOf = useT(problemMessages);
	const { store } = useStore();
	const { send, isBusy } = useStoreSend(store.id);
	const reader = useImportReader();
	const [target, setTarget] = useState<ImportTarget>("guests");
	const [draft, setDraft] = useState<Draft | null>(null);
	const [checked, setChecked] = useState<CheckedFile | null>(null);
	const [preview, setPreview] = useState<{ id: string; data: ImportPreview; choices: Choices } | null>(null);
	const [isReading, setIsReading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [startedId, setStartedId] = useState<string | null>(null);
	const [isQuitting, setIsQuitting] = useState(false);
	/** 送信済みのファイル。同じファイルなら送り直さない */
	const uploaded = useRef<{ source: ImportSource; target: ImportTarget; id: string } | null>(null);
	const step = draft?.step ?? null;
	const header = useRef<HTMLElement>(null);
	useEffect(() => {
		// 前の手順の下端のまま、次の手順を途中から見せない
		if (step) header.current?.scrollIntoView({ block: "start" });
	}, [step]);
	const blocker = useBlocker(draft !== null);
	const active = jobs.find(({ status }) => status === "running" || status === "failed");
	const finished = jobs.find(({ id, status }) => id === startedId && status === "done");

	const open = async (source: ImportSource, kind: ImportTarget, reading: FileReading = {}) => {
		setIsReading(true);
		setError(null);
		try {
			const result = await reader().run("open", source.content, kind, reading, context.lastColumnMaps[kind] ?? null);
			if (!result.ok) return setError(problemOf(result.problem.reason));
			setStartedId(null);
			setPreview(null);
			setDraft({
				source,
				reading,
				file: result.file,
				columns: result.file.columns,
				edits: {},
				answers: { defaultStartMinute: context.defaultStartMinute, priceIncludesTax: null, defaultMenuName: null },
				step: "columns",
			});
		} catch {
			setError(problemOf("not_text"));
		} finally {
			setIsReading(false);
		}
	};

	const columns = draft?.columns;
	const edits = draft?.edits;
	const answers = draft?.answers;
	useEffect(() => {
		if (!columns || !edits || !answers) return;
		let isCurrent = true;
		void reader()
			.run("check", {
				kind: target,
				columns: columns.map(({ index, field }) => ({ index, field })),
				edits,
				answers,
				context,
			})
			.then((result) => isCurrent && setChecked(result))
			.catch(() => isCurrent && setError(problemOf("not_text")));
		return () => {
			isCurrent = false;
		};
	}, [reader, target, columns, edits, answers, context, problemOf]);

	const quit = () => {
		if (uploaded.current && !startedId) void send("DELETE", `/imports/${uploaded.current.id}`);
		uploaded.current = null;
		setDraft(null);
		setChecked(null);
		setPreview(null);
		setError(null);
		setIsQuitting(false);
	};
	const goTo = (step: Step) => {
		setError(null);
		setPreview(null);
		setDraft((now) => now && { ...now, step });
	};

	const confirm = async (choices: Choices = {}, rest: RestAnswer = null) => {
		if (!draft || !checked) return;
		setError(null);
		if (uploaded.current?.source !== draft.source || uploaded.current.target !== target) {
			const query = new URLSearchParams({ kind: target, fileName: draft.source.fileName });
			const body = new Blob([draft.source.content as BlobPart], { type: IMPORT_FILE_TYPE });
			const sent = await send<ImportJobDetail>("POST", `/imports?${query}`, body, { timeoutMs: UPLOAD_TIMEOUT_MS });
			if (!sent.ok) return setError(sent.error);
			uploaded.current = { source: draft.source, target, id: sent.data.id };
		}
		const { id } = uploaded.current;
		const result = await send<ImportPreview>(
			"POST",
			`/imports/${id}/preview`,
			{
				read: draft.reading,
				columnMap: checked.map,
				edits: draft.edits,
				choices,
				answerForRest: rest,
				...draft.answers,
			},
			{ timeoutMs: UPLOAD_TIMEOUT_MS, isReadOnly: true },
		);
		if (!result.ok) return setError(result.error);
		setPreview({ id, data: result.data, choices });
		setDraft({ ...draft, step: "confirm" });
	};
	const run = async () => {
		if (!preview) return;
		const result = await send<ImportJobDetail>(
			"POST",
			`/imports/${preview.id}/run`,
			{ planKey: preview.data.planKey, hasConfirmedRights: true },
			{ timeoutMs: UPLOAD_TIMEOUT_MS },
		);
		if (result.ok) {
			uploaded.current = null;
			setStartedId(preview.id);
			setDraft(null);
			setPreview(null);
			return;
		}
		if (result.code === "IMPORT_PLAN_CHANGED") {
			await confirm(preview.choices);
			setError(failures.IMPORT_PLAN_CHANGED ?? null);
			return;
		}
		setError(result.error);
	};

	const missing = checked?.missing ?? [];
	const needsStartTime = useMemo(
		() => target === "past_reservations" && !columns?.some(({ field }) => field === "time" || field === "date_time"),
		[target, columns],
	);
	if (!draft)
		return (
			<>
				{finished && <JobResult id={finished.id} />}
				{active ? (
					<RunningJob job={active} />
				) : (
					<SourcePicker
						context={context}
						target={target}
						onTargetChange={setTarget}
						onPick={(source) => void open(source, target)}
						isBusy={isReading}
						error={error}
					/>
				)}
				<ImportHistory jobs={jobs} />
			</>
		);
	const at = STEPS.indexOf(draft.step);
	const needsTax = target === "menus" && draft.answers.priceIncludesTax === null && checked?.needsTaxAnswer === true;
	return (
		<>
			<header ref={header} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 pb-5">
				<div className="min-w-0">
					<p className="text-note tabular-nums text-ink-3">{t("stepOf", { step: at + 1 })}</p>
					<h2 className="text-section font-bold">{t(STEP_TITLES[draft.step])}</h2>
					<p className="break-all text-note text-ink-3">
						{t("fileRows", { name: draft.source.fileName, rows: draft.file.dataRows })}
					</p>
				</div>
				<Button variant="quiet" onClick={() => setIsQuitting(true)}>
					{t("quit")}
				</Button>
			</header>
			{draft.step === "columns" && (
				<ColumnsStep
					target={target}
					file={draft.file}
					columns={draft.columns}
					missing={missing}
					reading={draft.reading}
					isPasted={typeof draft.source.content === "string"}
					onColumnsChange={(next) => setDraft({ ...draft, columns: next })}
					onReadingChange={(reading) => void open(draft.source, target, reading)}
					onTargetChange={(kind) => {
						setTarget(kind);
						void open(draft.source, kind, draft.reading);
					}}
				/>
			)}
			{draft.step === "fix" && checked && (
				<FixStep
					target={target}
					checked={checked}
					edits={draft.edits}
					onEditsChange={(next) => setDraft({ ...draft, edits: next })}
					answers={draft.answers}
					onAnswersChange={(next) => setDraft({ ...draft, answers: next })}
					needsStartTime={needsStartTime}
					dayEndHour={context.dayEndHour}
				/>
			)}
			{draft.step === "confirm" && preview && (
				<ConfirmStep
					target={target}
					preview={preview.data}
					error={error}
					isBusy={isBusy}
					onAnswer={(choices, rest) => void confirm(choices, rest)}
					onRun={() => void run()}
				/>
			)}
			{draft.step !== "confirm" && error && (
				<p role="alert" className="pb-4 text-body font-semibold text-danger">
					{error}
				</p>
			)}
			<footer className="flex flex-wrap gap-2 border-t border-line pt-5">
				{at > 0 && <Button onClick={() => goTo(STEPS[at - 1]!)}>{t("back")}</Button>}
				{draft.step === "columns" && (
					<Button
						variant="primary"
						disabledReason={missing.length > 0 ? t("columnsNeeded") : null}
						isBusy={isReading || !checked}
						onClick={() => goTo("fix")}>
						{t("next")}
					</Button>
				)}
				{draft.step === "fix" && (
					<Button
						variant="primary"
						isBusy={isBusy}
						disabledReason={needsTax ? t("taxNeeded") : null}
						onClick={() => void confirm()}>
						{isBusy ? t("checking") : t("next")}
					</Button>
				)}
			</footer>
			<ConfirmDialog
				isOpen={isQuitting || blocker.state === "blocked"}
				onClose={() => {
					setIsQuitting(false);
					blocker.reset?.();
				}}
				onConfirm={() => {
					quit();
					blocker.proceed?.();
				}}
				title={t("quitTitle")}
				body={t("quitBody")}
				confirmLabel={t("quit")}
			/>
		</>
	);
}
const STEP_TITLES = { columns: "stepColumns", fix: "stepFix", confirm: "stepConfirm" } as const;

/** 読み取りの処理は、初めて使うときに起動し、画面を離れるときに終える */
function useImportReader(): () => ImportReader {
	const ref = useRef<ImportReader | null>(null);
	useEffect(
		() => () => {
			ref.current?.close();
			ref.current = null;
		},
		[],
	);
	return useMemo(() => () => (ref.current ??= new ImportReader()), []);
}
