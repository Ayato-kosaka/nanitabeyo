import type { NoteLevel, RowEdits, RowNote } from "@shared/domain/import";
import type { ImportTarget } from "@shared/contracts/imports";
import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { Button, ChipGroup, EmptyState, Field, Input, RadioList, Section, TimeField } from "../../../ui";
import { CountList } from "./CountList";
import { importMessages, noteMessages, VALUE_WORDS } from "./messages";
import { fieldOptions, type Answers, type CheckedFile, type RowToFix } from "./tasks";

type Filter = "all" | "blocked" | "check";
const levelOf = (row: RowToFix): NoteLevel =>
	row.notes.some(({ level }) => level === "blocked") ? "blocked" : "check";

export function FixStep({
	target,
	checked,
	edits,
	onEditsChange,
	answers,
	onAnswersChange,
	needsStartTime,
	dayEndHour,
}: {
	target: ImportTarget;
	checked: CheckedFile;
	edits: RowEdits;
	onEditsChange: (edits: RowEdits) => void;
	answers: Answers;
	onAnswersChange: (answers: Answers) => void;
	/** 時刻の無い過去の予約がある */
	needsStartTime: boolean;
	dayEndHour: number;
}) {
	const t = useT(importMessages);
	const noteText = useT(noteMessages);
	const [filter, setFilter] = useState<Filter>("all");
	const { summary, rows, ready } = checked;
	const labels = new Map(fieldOptions(target).map(({ id, label }) => [id, label]));
	const shown = rows.filter((row) => filter === "all" || (!row.isSkipped && levelOf(row) === filter));
	const total = summary.rowsBlocked + summary.rowsToCheck + rows.filter(({ isSkipped }) => isSkipped).length;
	const automatic = summary.groups.filter(({ level }) => level === "fixed");
	const edit = (rowNo: number, change: { isSkipped?: boolean; values?: Record<string, string> }) => {
		const before = edits[rowNo];
		onEditsChange({ ...edits, [rowNo]: { ...before, ...change, values: { ...before?.values, ...change.values } } });
	};
	return (
		<>
			<Section>
				<p className="max-w-[60ch] text-body text-ink-2">{t("fixBody")}</p>
				<CountList
					items={[
						{ label: t("fixReady"), count: ready },
						{ label: t("fixBlocked"), count: summary.rowsBlocked },
						{ label: t("fixCheck"), count: summary.rowsToCheck },
						{ label: t("fixFixed"), count: summary.rowsFixed },
					]}
				/>
			</Section>
			{needsStartTime && (
				<Section title={t("defaultTime")} description={t("defaultTimeHint")}>
					<div className="max-w-60">
						<TimeField
							aria-label={t("defaultTime")}
							from={5 * 60}
							to={dayEndHour * 60}
							value={answers.defaultStartMinute ?? null}
							onChange={(defaultStartMinute) => onAnswersChange({ ...answers, defaultStartMinute })}
						/>
					</div>
				</Section>
			)}
			{target === "menus" && (
				<Section title={t("taxTitle")}>
					<div className="flex max-w-[30rem] flex-col gap-5">
						<RadioList
							label={t("taxTitle")}
							value={answers.priceIncludesTax === true ? "in" : answers.priceIncludesTax === false ? "out" : null}
							onChange={(value) => onAnswersChange({ ...answers, priceIncludesTax: value === "in" })}
							options={[
								{ value: "in", label: t("taxIncluded") },
								{ value: "out", label: t("taxExcluded") },
							]}
						/>
						<Field label={t("menuName")} hint={t("menuNameHint")}>
							<Input
								maxLength={100}
								value={answers.defaultMenuName ?? ""}
								onChange={(event) => onAnswersChange({ ...answers, defaultMenuName: event.target.value || null })}
							/>
						</Field>
					</div>
				</Section>
			)}
			{rows.length === 0 ? (
				<EmptyState title={t("fixNone")} body={t("fixNoneBody")} />
			) : (
				<Section>
					<ChipGroup
						label={t("fixShow")}
						value={filter}
						onChange={setFilter}
						options={[
							{ value: "all", label: `${t("filterAll")} ${total}` },
							{ value: "blocked", label: `${t("fixBlocked")} ${summary.rowsBlocked}` },
							{ value: "check", label: `${t("fixCheck")} ${summary.rowsToCheck}` },
						]}
					/>
					<ul className="divide-y divide-line border-y border-line">
						{shown.map((row) => (
							<li key={row.rowNo} className="flex flex-col gap-3 py-4">
								<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
									<p className="min-w-0 break-words text-body font-semibold">
										<span className="pr-2 tabular-nums text-ink-3">{t("rowNo", { no: row.rowNo })}</span>
										{row.title || t("noName")}
									</p>
									<Button variant="quiet" onClick={() => edit(row.rowNo, { isSkipped: !row.isSkipped })}>
										{row.isSkipped ? t("rowRestore") : t("rowSkip")}
									</Button>
								</div>
								{row.isSkipped ? (
									<p className="text-note text-ink-3">{t("rowSkipped")}</p>
								) : (
									row.notes.map((note) => (
										<NoteLine
											key={`${note.field}-${note.code}`}
											note={note}
											text={noteText(note.code as Parameters<typeof noteText>[0])}
											label={labels.get(note.field) ?? null}
											onApply={(value) => edit(row.rowNo, { values: { [note.field]: value } })}
										/>
									))
								)}
							</li>
						))}
					</ul>
					{total > rows.length && <p className="text-note text-ink-3">{t("more", { count: total - rows.length })}</p>}
				</Section>
			)}
			{automatic.length > 0 && (
				<Section title={t("fixAuto")}>
					<CountList
						items={automatic.map(({ field, code, count }) => ({
							label: `${labels.get(field) ?? ""} ${noteText(code as Parameters<typeof noteText>[0])}`.trim(),
							count,
						}))}
					/>
				</Section>
			)}
		</>
	);
}

function NoteLine({
	note,
	text,
	label,
	onApply,
}: {
	note: RowNote;
	text: string;
	label: string | null;
	onApply: (value: string) => void;
}) {
	const t = useT(importMessages);
	const [value, setValue] = useState(note.before);
	const after = note.after === null ? null : (VALUE_WORDS[note.after] ?? note.after);
	return (
		<div className="grid items-end gap-x-6 gap-y-2 md:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
			<div className="min-w-0 text-note text-ink-2">
				<p className={note.level === "blocked" ? "font-semibold text-danger" : "font-semibold text-warn"}>{text}</p>
				<p className="break-words">{t("fileValue", { value: note.before || t("emptyValue") })}</p>
				{note.level === "check" && (
					<p className="break-words">{after ? t("willBe", { value: after }) : t("notStored")}</p>
				)}
			</div>
			{label && (
				<form
					className="flex items-center gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						onApply(value);
					}}>
					<Input
						aria-label={t("editField", { field: label })}
						placeholder={label}
						value={value}
						onChange={(event) => setValue(event.target.value)}
						className="min-w-0 flex-1"
					/>
					<Button type="submit">{t("apply")}</Button>
				</form>
			)}
		</div>
	);
}
