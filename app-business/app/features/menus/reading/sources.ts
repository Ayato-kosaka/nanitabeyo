/**
 * #2246 貼り付けた文章と、表のファイルの読み取り。写真と同じ検査（価格の桁・重複）を通して、確認の表の行にする。
 *
 * 【設計】
 * - 表の読み取りは «データの取り込み» と同じ規則（shared/domain/import）を使う。料理の表の書き方の判定を 2 か所に置かない。
 * - 店舗が確定していない値（酒類の推定など）は、注意として行に付け、確認を求める。
 */
import {
	convertMenus,
	guessColumns,
	type ImportedMenuItem,
	type ImportTable,
	missingFields,
	type NoteCode,
	readTable,
	type ReadError,
	toColumnMap,
} from "@shared/domain/import";
import { MENU_LABELS, parsePastedMenu, type MenuLabel, type TaxToday } from "@shared/domain/menu";
import { type ReadItem, toReadingRows } from "@shared/domain/menuReading";
import { cutText } from "@shared/domain/storableText";
import { toDraftRow, type DraftRow, type ExtraValues, type TableNote } from "./draft";

const newId = () => crypto.randomUUID();
const readItem = (part: Pick<ReadItem, "name" | "section" | "price"> & Partial<ReadItem>): ReadItem => ({
	description: null,
	priceWithTax: null,
	lunchPrice: null,
	servingSlots: [],
	priceNote: null,
	isAlcohol: false,
	isNameUnsure: false,
	isPriceUnsure: false,
	...part,
});

export type RowsContext = { page: number; tax: TaxToday; known: readonly DraftRow[] };

/** 1 行に 1 品を書いた文章（【見出し】と «料理名 価格»） */
export function rowsOfText(text: string, { page, tax, known }: RowsContext): DraftRow[] {
	let section: string | null = null;
	const items: ReadItem[] = [];
	for (const line of parsePastedMenu(text)) {
		if (line.kind === "section") section = line.name;
		else items.push(readItem({ section, name: line.name, price: line.price }));
	}
	const reading = { isTaxIncluded: null, problem: null, items };
	return toReadingRows([{ page, reading }], tax, newId, known).map((row) => toDraftRow(row));
}

export type TableColumn = {
	index: number;
	header: string;
	field: string | null;
	samples: readonly string[];
};
export type OpenedTable = { table: ImportTable; columns: readonly TableColumn[] };
const SAMPLES = 3;

function samplesOf(table: ImportTable, index: number): string[] {
	const samples = new Set<string>();
	for (const { cells } of table.rows) {
		const text = cells[index]?.trim();
		if (text) samples.add(cutText(text, 60));
		if (samples.size === SAMPLES) break;
	}
	return [...samples];
}
export function openTable(
	content: Uint8Array | string,
	headerRowNo?: number | null,
): { ok: true; opened: OpenedTable } | { ok: false; reason: ReadError } {
	const read = readTable(content, { kind: "menus", headerRowNo });
	if (!read.ok) return { ok: false, reason: read.reason };
	const { table } = read;
	const columns = guessColumns(table, "menus").map(({ index, header, field }) => ({
		index,
		header,
		field,
		samples: samplesOf(table, index),
	}));
	return { ok: true, opened: { table, columns } };
}

/** 貼り付けた文字が表計算ソフトのセルか。料理名の列を判定できない場合は、文章として読む */
export function openPastedTable(text: string): OpenedTable | null {
	if (!text.includes("\t")) return null;
	const read = openTable(text);
	return read.ok && read.opened.columns.some(({ field }) => field === "name") ? read.opened : null;
}

/** アレルギーは登録後に料理ごとに確認する。価格がない料理は、写真と同じ検査で確認を求める */
const IGNORED_NOTES: readonly NoteCode[] = ["allergen_needs_confirm", "allergen_unknown", "price_missing"];
const isMenuLabel = (label: string): label is MenuLabel => (MENU_LABELS as readonly string[]).includes(label);

function extraOf(item: ImportedMenuItem): ExtraValues {
	const labels = item.labels.filter(isMenuLabel);
	const isAllergenConfirmed = item.allergenStatus !== "unchecked";
	return {
		...(item.takeoutPriceAmount === null ? {} : { takeoutPriceAmount: item.takeoutPriceAmount }),
		...(item.deliveryPriceAmount === null ? {} : { deliveryPriceAmount: item.deliveryPriceAmount }),
		...(labels.length > 0 ? { labels } : {}),
		...(item.isSignature ? { isSignature: true } : {}),
		...(item.nameEn || item.descriptionEn
			? {
					translations: {
						en: {
							...(item.nameEn ? { name: item.nameEn } : {}),
							...(item.descriptionEn ? { description: item.descriptionEn } : {}),
						},
					},
				}
			: {}),
		...(item.sizes.length > 0 ? { options: item.sizes.map((size) => ({ kind: "size" as const, ...size })) } : {}),
		...(isAllergenConfirmed
			? {
					allergenStatus: item.allergenStatus,
					allergens: [...item.allergens] as ExtraValues["allergens"],
					mayContain: [...item.mayContain] as ExtraValues["mayContain"],
				}
			: {}),
	};
}

export type TableRows = {
	/** 必須の項目（料理名）に割り当てた列がない */
	isNameMissing: boolean;
	rows: DraftRow[];
	/** 料理名がないため登録しない行の数 */
	skipped: number;
	/** 価格はあるが、税込か税抜かが表に書かれていない */
	needsTaxAnswer: boolean;
};
export function rowsOfTable(
	table: ImportTable,
	columns: readonly Pick<TableColumn, "index" | "field">[],
	{ page, tax, known }: RowsContext,
): TableRows {
	const map = toColumnMap(table, "menus", columns);
	if (missingFields("menus", map.columns).length > 0)
		return { isNameMissing: true, rows: [], skipped: 0, needsTaxAnswer: false };
	// 見出しだけの行と見本の行は、登録しない行の数に含めない
	const converted = convertMenus(table, map).filter(({ skipReason }) => skipReason === null);
	const usable = converted.flatMap(({ record, notes }) => (record ? [{ record, notes }] : []));
	const items = usable.map(({ record }) =>
		readItem({
			section: record.sectionName,
			name: record.name,
			description: record.description,
			// 税の区分は料理ごとに異なる場合があるため、下で行ごとに設定する
			price: record.priceAmount,
			lunchPrice: record.lunchPriceAmount,
			servingSlots: record.servingSlots,
			priceNote: record.priceNote,
			isAlcohol: record.isAlcohol,
		}),
	);
	const reading = { isTaxIncluded: null, problem: null, items };
	const rows = toReadingRows([{ page, reading }], tax, newId, known).map((row, index) => {
		const { record, notes } = usable[index];
		return toDraftRow(
			{ ...row, isTaxIncluded: record.priceIncludesTax ?? true },
			{
				extra: extraOf(record),
				notes: notes.flatMap(({ level, field, code, before }): TableNote[] =>
					level === "fixed" || IGNORED_NOTES.includes(code) ? [] : [{ field, code, before }],
				),
			},
		);
	});
	return {
		isNameMissing: false,
		rows,
		skipped: converted.length - usable.length,
		needsTaxAnswer: usable.some(({ record }) => record.priceAmount !== null && record.priceIncludesTax === null),
	};
}
