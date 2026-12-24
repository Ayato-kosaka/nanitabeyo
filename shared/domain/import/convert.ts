/**
 * #2194 1 行ずつ «店が決めた列» で読み、直した所と見るべき所を集める。種類ごとの読み方は
 * guests.ts / reservations.ts / menus.ts / hours.ts が持つ。
 */
import type { ColumnMap } from "./columns";
import { EXAMPLE_FIELD, exampleOf } from "./fields";
import type { ImportRow, NoteCode, NoteLevel, RowNote } from "./notes";
import type { ImportTable } from "./read";
import { cleanCell, nfkc, truncate } from "./text";

/**
 * 店が画面で直したもの。元のファイルには触らず、上から重ねて読み直す。
 * 行番号 → 飛ばすか、項目ごとの新しい値（文字のまま）
 */
export type RowEdits = Readonly<
	Record<number, { isSkipped?: boolean; values?: Readonly<Record<string, string>> } | undefined>
>;

/** 1 行を読む道具。項目の名前で値を取り、直した所を書き留める */
export type RowReader = {
	rowNo: number;
	/** 項目の値（外側を剥がしたもの）。列が無ければ空文字 */
	get: (field: string) => string;
	/** その項目に列が当たっているか、店が値を入れたか */
	has: (field: string) => boolean;
	/** «メモに足す» 列。見出しつき */
	extras: () => readonly string[];
	note: (level: NoteLevel, field: string, code: NoteCode, before: string, after?: string | null) => void;
	/** 長すぎる文を DB の上限で切り、切ったことを残す */
	cut: (field: string, text: string, max: number) => string;
};

export type RowConverter<R> = (reader: RowReader) => { key: string; record: R | null; isHeading?: boolean };

const exampleKey = (text: string) => nfkc(text).replace(/\s/g, "");

/**
 * ひな形（templateCsv）の見本の行か。消し忘れたまま上げると «見本 花子» が客になり、大みそかの席が 1 つ埋まる。
 * **名前を書き換えてあれば、店の行として読む**
 */
function exampleMatcher(kind: ColumnMap["kind"]): (get: RowReader["get"]) => boolean {
	const field = EXAMPLE_FIELD[kind];
	const expected = exampleKey(exampleOf(kind, field));
	return (get) => exampleKey(get(field)) === expected;
}

export function convertRows<R>(
	table: ImportTable,
	map: ColumnMap,
	edits: RowEdits | undefined,
	convert: RowConverter<R>,
): readonly ImportRow<R>[] {
	const indexOf = new Map<string, number>();
	const extras: { header: string; index: number }[] = [];
	for (const { index, field, header } of map.columns) {
		if (field === "extra") extras.push({ index, header });
		else if (field !== null) indexOf.set(field, index);
	}
	const isExample = exampleMatcher(map.kind);
	return table.rows.map(({ rowNo, cells }): ImportRow<R> => {
		const edit = edits?.[rowNo];
		const notes: RowNote[] = [];
		const get = (field: string): string => {
			const edited = edit?.values?.[field];
			if (edited !== undefined) return edited.trim();
			const index = indexOf.get(field);
			return index === undefined ? "" : cleanCell(cells[index]);
		};
		// 読む前に抜ける。読むと、見本の «前菜» や «見本 本店» が、次の空の行へ引き継がれる
		if (!edit?.isSkipped && isExample(get))
			return { rowNo, key: `row:${rowNo}`, record: null, skipReason: "example", notes };
		const note: RowReader["note"] = (level, field, code, before, after = null) => {
			notes.push({ level, field, code, before, after });
		};
		const reader: RowReader = {
			rowNo,
			get,
			has: (field) => indexOf.has(field) || edit?.values?.[field] !== undefined,
			extras: () =>
				extras.flatMap(({ header, index }) => {
					const value = cleanCell(cells[index]);
					return value === "" ? [] : [header === "" ? value : `${header}: ${value}`];
				}),
			note,
			cut: (field, text, max) => {
				const cutText = truncate(text, max);
				if (cutText !== text) note("check", field, "too_long", text, cutText);
				return cutText;
			},
		};
		// 欄が見出しより多い行は、途中の区切り文字で右へずれている疑いがある
		if (cells.length > table.headers.length && cells.slice(table.headers.length).some((cell) => cell.trim() !== ""))
			note("check", "row", "too_many_cells", cells.slice(table.headers.length).join(" "));
		if (cells.some((cell) => cell.includes("\ufffd"))) note("check", "row", "broken_text", "");
		const { key, record, isHeading } = convert(reader);
		const isBlocked = notes.some(({ level }) => level === "blocked");
		const skipReason = edit?.isSkipped ? "by_store" : isHeading ? "heading" : null;
		return { rowNo, key, record: isBlocked ? null : record, skipReason, notes };
	});
}
