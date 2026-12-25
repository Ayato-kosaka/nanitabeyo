import {
	convertGuests,
	convertMenus,
	convertReservations,
	guessColumns,
	guessKind,
	type ImportedMenuItem,
	IMPORT_FIELDS,
	type ImportRow,
	type ImportTable,
	missingFields,
	type NoteSummary,
	readTable,
	type ReadOptions,
	type RowEdits,
	type RowNote,
	summarizeNotes,
	type TableDelimiter,
	type TableEncoding,
	toColumnMap,
} from "@shared/domain/import";
import type { ColumnMap, ImportKind } from "@shared/domain/import";
import type { ImportContext, ImportReadProblem, ImportTarget, PreviewImportInput } from "@shared/contracts/imports";

export type ImportSource = { fileName: string; content: Uint8Array | string };
export type FileReading = Pick<ReadOptions, "encoding" | "delimiter" | "headerRowNo">;
export type ImportColumn = {
	index: number;
	header: string;
	field: string | null;
	/** 自動の割り当てに自信が無い */
	isUnsure: boolean;
	samples: readonly string[];
};
export type OpenedFile = {
	encoding: TableEncoding | null;
	delimiter: TableDelimiter;
	headerRowNo: number | null;
	dataRows: number;
	columns: readonly ImportColumn[];
	/** 中身から見た、このファイルの種類 */
	guessedKind: ImportKind | null;
	unclosedQuoteRowNos: readonly number[];
	brokenChars: number;
};
export type Answers = Pick<PreviewImportInput, "defaultStartMinute" | "priceIncludesTax" | "defaultMenuName">;
export type CheckInput = {
	kind: ImportTarget;
	columns: readonly { index: number; field: string | null }[];
	edits: RowEdits;
	answers: Answers;
	context: Pick<ImportContext, "today" | "timeZone" | "dayEndHour" | "areaCode" | "courses" | "tables">;
};
export type RowToFix = {
	rowNo: number;
	title: string;
	isSkipped: boolean;
	notes: readonly RowNote[];
};
export type CheckedFile = {
	map: ColumnMap;
	missing: readonly (readonly string[])[];
	/** 価格はあるが、税込か税抜かがファイルに書かれていない */
	needsTaxAnswer: boolean;
	/** 登録する行。除外した行と、修正が必要な行を含まない */
	ready: number;
	summary: NoteSummary;
	/** 修正が必要な行・確認が必要な行・除外した行。先頭の `MAX_ROWS` 行 */
	rows: readonly RowToFix[];
};

const MAX_ROWS = 300;
const SAMPLES = 3;
const UNSURE_BELOW = 0.9;

/** 表そのものは持ち続け、画面へは見出しと見本だけを返す。5 万行を画面へ渡すと操作が止まる */
export class ImportSheet {
	private table: ImportTable | null = null;

	open(
		content: Uint8Array | string,
		kind: ImportTarget,
		reading: FileReading,
		saved: ColumnMap | null,
	): { ok: true; file: OpenedFile } | { ok: false; problem: ImportReadProblem } {
		const read = readTable(content, { ...reading, kind });
		if (!read.ok) return { ok: false, problem: { reason: read.reason, actual: read.actual } };
		const { table } = read;
		this.table = table;
		return {
			ok: true,
			file: {
				encoding: table.encoding,
				delimiter: table.delimiter,
				headerRowNo: table.headerRowNo,
				dataRows: table.rows.length,
				columns: guessColumns(table, kind, saved).map(({ index, header, field, confidence }) => ({
					index,
					header,
					field,
					isUnsure: field !== null && confidence < UNSURE_BELOW,
					samples: samplesOf(table, index),
				})),
				guessedKind: guessKind(table),
				unclosedQuoteRowNos: table.unclosedQuoteRowNos.slice(0, SAMPLES),
				brokenChars: table.brokenChars,
			},
		};
	}

	check({ kind, columns, edits, answers, context }: CheckInput): CheckedFile {
		if (!this.table) throw new Error("IMPORT_FILE_NOT_OPEN");
		const map = toColumnMap(this.table, kind, columns);
		const missing = missingFields(kind, map.columns);
		const rows = missing.length > 0 ? [] : this.convert(map, kind, edits, answers, context);
		const toFix = rows.filter(
			({ skipReason, notes }) =>
				skipReason === "by_store" || (skipReason === null && notes.some(({ level }) => level !== "fixed")),
		);
		return {
			map,
			missing,
			needsTaxAnswer: kind === "menus" && rows.some(lacksTax),
			ready: rows.filter(({ record, skipReason }) => record !== null && skipReason === null).length,
			summary: summarizeNotes(rows),
			rows: toFix.slice(0, MAX_ROWS).map((row) => ({
				rowNo: row.rowNo,
				title: titleOf(row.record),
				isSkipped: row.skipReason === "by_store",
				notes: row.notes.filter(({ level }) => level !== "fixed"),
			})),
		};
	}

	private convert(
		map: ColumnMap,
		kind: ImportTarget,
		edits: RowEdits,
		answers: Answers,
		context: CheckInput["context"],
	): readonly ImportRow<object>[] {
		const table = this.table!;
		if (kind === "guests") return convertGuests(table, map, { ...context, edits });
		if (kind === "menus")
			return convertMenus(table, map, {
				priceIncludesTax: answers.priceIncludesTax ?? null,
				defaultMenuName: answers.defaultMenuName ?? null,
				edits,
			});
		return convertReservations(table, map, {
			...context,
			kind,
			nowMs: Date.now(),
			defaultStartMinute: answers.defaultStartMinute ?? null,
			edits,
		});
	}
}

const lacksTax = ({ record }: ImportRow<object>) => {
	const { priceAmount, priceIncludesTax } = (record ?? {}) as Partial<ImportedMenuItem>;
	return typeof priceAmount === "number" && priceIncludesTax === null;
};
function samplesOf(table: ImportTable, index: number): string[] {
	const samples: string[] = [];
	for (const { cells } of table.rows) {
		const text = cells[index]?.trim();
		if (text && !samples.includes(text)) samples.push(text.slice(0, 60));
		if (samples.length === SAMPLES) break;
	}
	return samples;
}
function titleOf(record: object | null): string {
	const { name, guestName } = (record ?? {}) as { name?: string | null; guestName?: string | null };
	return name ?? guestName ?? "";
}

export const fieldOptions = (kind: ImportTarget) => IMPORT_FIELDS[kind].map(({ id, label }) => ({ id, label }));
