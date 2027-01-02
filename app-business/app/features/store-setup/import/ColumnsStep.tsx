import { TABLE_ENCODINGS, type ImportKind, type TableEncoding } from "@shared/domain/import";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { Badge, Button, Field, LinkButton, List, Notice, Section, Select } from "../../../ui";
import { encodingMessages, importMessages, targetMessages } from "./messages";
import {
	FILE_TARGETS,
	fieldOptions,
	type FileReading,
	type FileTarget,
	type ImportColumn,
	type OpenedFile,
} from "./tasks";

const NOT_IMPORTED = "-";
const HEADER_ROWS = 10;
const isTarget = (kind: ImportKind | null): kind is FileTarget =>
	(FILE_TARGETS as readonly (string | null)[]).includes(kind);

/** 列 → 項目。1 つの項目に割り当てられる列は 1 つなので、移したら元の列を外す（メモへの追記だけは何列でもよい） */
export function assignField(
	columns: readonly ImportColumn[],
	index: number,
	field: string | null,
): readonly ImportColumn[] {
	return columns.map((column) => {
		if (column.index === index) return { ...column, field, isUnsure: false };
		return field !== null && field !== "extra" && column.field === field ? { ...column, field: null } : column;
	});
}

export function ColumnsStep({
	target,
	file,
	columns,
	missing,
	reading,
	isPasted,
	onColumnsChange,
	onReadingChange,
	onTargetChange,
}: {
	target: FileTarget;
	file: OpenedFile;
	columns: readonly ImportColumn[];
	missing: readonly (readonly string[])[];
	reading: FileReading;
	isPasted: boolean;
	onColumnsChange: (columns: readonly ImportColumn[]) => void;
	onReadingChange: (reading: FileReading) => void;
	onTargetChange: (target: FileTarget) => void;
}) {
	const t = useT(importMessages);
	const nameOf = useT(targetMessages);
	const { store } = useStore();
	const encodingOf = useT(encodingMessages);
	const fields = fieldOptions(target);
	const labels = new Map(fields.map(({ id, label }) => [id, label]));
	const isReservation = (kind: ImportKind | null) => kind === "future_reservations" || kind === "past_reservations";
	const other =
		isTarget(file.guessedKind) &&
		file.guessedKind !== target &&
		!(isReservation(file.guessedKind) && isReservation(target))
			? file.guessedKind
			: null;
	const headerValue = reading.headerRowNo === undefined ? "auto" : String(reading.headerRowNo ?? "none");
	return (
		<>
			<div className="flex flex-col gap-3 empty:hidden">
				{other && (
					<Notice
						tone="warn"
						action={
							<Button onClick={() => onTargetChange(other)}>{t("otherKindAction", { target: nameOf(other) })}</Button>
						}>
						{t("otherKind", { target: nameOf(other) })}
					</Notice>
				)}
				{file.guessedKind === "menus" && (
					<Notice tone="warn" action={<LinkButton to={`/app/${store.id}/menus/import`}>{t("menuLink")}</LinkButton>}>
						{t("menuFile")}
					</Notice>
				)}
				{file.brokenChars > 0 && <Notice tone="warn">{t("broken", { count: file.brokenChars })}</Notice>}
				{file.unclosedQuoteRowNos.length > 0 && (
					<Notice tone="warn">{t("unclosed", { rows: file.unclosedQuoteRowNos.join("・") })}</Notice>
				)}
				{missing.length > 0 && (
					<Notice tone="danger">
						{t("columnsMissing", {
							fields: missing.map((group) => group.map((id) => `「${labels.get(id) ?? id}」`).join(t("or"))).join("、"),
						})}
					</Notice>
				)}
			</div>
			<Section>
				<p className="max-w-[60ch] text-body text-ink-2">{t("columnsBody")}</p>
				<List>
					{columns.map((column) => {
						const header = column.header || t("columnNo", { no: column.index + 1 });
						return (
							<li
								key={column.index}
								className="grid items-center gap-x-6 gap-y-2 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
								<div className="min-w-0">
									<p className="flex flex-wrap items-center gap-2 text-body font-semibold">
										<span className="min-w-0 break-words">{header}</span>
										{column.isUnsure && <Badge tone="warn">{t("unsure")}</Badge>}
									</p>
									<p className="truncate text-note text-ink-3">{column.samples.join(" ／ ") || t("noSample")}</p>
								</div>
								<Select
									aria-label={header}
									value={column.field ?? NOT_IMPORTED}
									onChange={(value) =>
										onColumnsChange(assignField(columns, column.index, value === NOT_IMPORTED ? null : value))
									}
									options={[
										{ value: NOT_IMPORTED, label: t("notImported") },
										...fields.map(({ id, label }) => ({ value: id, label })),
									]}
								/>
							</li>
						);
					})}
				</List>
			</Section>
			<Section title={t("howRead")}>
				<div className="grid gap-4 md:max-w-[40rem] md:grid-cols-2">
					{!isPasted && (
						<Field label={t("encoding")}>
							<Select
								value={reading.encoding ?? "auto"}
								onChange={(value) =>
									onReadingChange({
										...reading,
										encoding: value === "auto" ? undefined : (value as TableEncoding),
									})
								}
								options={[
									{
										value: "auto",
										label: file.encoding ? `${t("auto")}（${encodingOf(file.encoding)}）` : t("auto"),
									},
									...TABLE_ENCODINGS.map((value) => ({ value, label: encodingOf(value) })),
								]}
							/>
						</Field>
					)}
					<Field label={t("headerRow")}>
						<Select
							value={headerValue}
							onChange={(value) =>
								onReadingChange({
									...reading,
									headerRowNo: value === "auto" ? undefined : value === "none" ? null : Number(value),
								})
							}
							options={[
								{
									value: "auto",
									label: `${t("auto")}（${file.headerRowNo === null ? t("headerNone") : t("headerAt", { no: file.headerRowNo })}）`,
								},
								{ value: "none", label: t("headerNone") },
								...Array.from({ length: HEADER_ROWS }, (_, index) => ({
									value: String(index + 1),
									label: t("headerAt", { no: index + 1 }),
								})),
							]}
						/>
					</Field>
				</div>
			</Section>
		</>
	);
}
