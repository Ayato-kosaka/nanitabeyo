import assert from "node:assert/strict";
import { guessColumns, toColumnMap, type ColumnMap } from "../columns";
import type { ImportKind } from "../fields";
import type { ImportRow, NoteCode } from "../notes";
import { readTable, type ImportTable, type ReadOptions } from "../read";

let reverse: Map<string, number[]> | null = null;

/** Shift_JIS で書き出したファイルのバイト列。標準の部品は読む方しか無いので、全部の 2 バイトを読んで逆引きを作る */
export function toShiftJis(text: string): Uint8Array {
	if (!reverse) {
		reverse = new Map();
		const decoder = new TextDecoder("shift_jis");
		const add = (bytes: number[]) => {
			const char = decoder.decode(Uint8Array.from(bytes));
			if (!char.includes("\ufffd") && [...char].length === 1 && !reverse?.has(char)) reverse?.set(char, bytes);
		};
		for (let byte = 0; byte < 256; byte += 1) add([byte]);
		for (let lead = 0x81; lead <= 0xfc; lead += 1) for (let trail = 0x40; trail <= 0xfc; trail += 1) add([lead, trail]);
	}
	return Uint8Array.from([...text].flatMap((char) => reverse?.get(char) ?? [0x3f]));
}

/** 使った計算時間（ミリ秒）。時計で計ると、ほかの検査と同時に流れるだけで遅く見える */
export function cpuMs(): number {
	const { user, system } = process.cpuUsage();
	return (user + system) / 1000;
}

export function read(input: string | Uint8Array, options?: ReadOptions): ImportTable {
	const result = readTable(input, options);
	assert.ok(result.ok, `読めませんでした: ${result.ok ? "" : result.reason}`);
	const { total, ...parts } = result.table.counts;
	assert.equal(
		Object.values(parts).reduce((sum, count) => sum + count, 0),
		total,
		"行の数の内訳が、ファイルの行数と合わない",
	);
	return result.table;
}

export function open(input: string | Uint8Array, kind: ImportKind): { table: ImportTable; map: ColumnMap } {
	const table = read(input, { kind });
	return { table, map: toColumnMap(table, kind, guessColumns(table, kind)) };
}

/** 見出し → 当てた項目 */
export const mapping = (map: ColumnMap) => Object.fromEntries(map.columns.map(({ header, field }) => [header, field]));

export const codes = (row: ImportRow<unknown>, level?: string): NoteCode[] =>
	row.notes.filter((note) => !level || note.level === level).map(({ code }) => code);
