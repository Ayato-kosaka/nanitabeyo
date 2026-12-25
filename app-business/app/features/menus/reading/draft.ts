import type { DishCategoryChoice, NewMenuItem } from "@shared/contracts/menus";
import type { NoteCode } from "@shared/domain/import";
import type { ServingSlot } from "@shared/domain/menu";
import type { ReadingRow, RowIssue } from "@shared/domain/menuReading";

/** 表の項目ごとの注意。before は表に書かれていた値 */
export type TableNote = { field: string; code: NoteCode; before: string };
/** 表に列がある場合だけ読み取る項目。確認の表には要約を表示し、登録後に料理の編集で変更する */
export type ExtraValues = Partial<
	Pick<
		NewMenuItem,
		| "takeoutPriceAmount"
		| "deliveryPriceAmount"
		| "labels"
		| "isSignature"
		| "translations"
		| "options"
		| "allergenStatus"
		| "allergens"
		| "mayContain"
	>
>;
/**
 * 登録する前の 1 行。写真・文章・ファイルのどれから読み取った料理も同じ形にする。
 * isDoubted は確認した後も変わらない（確認した行が、入力中に別の場所へ移動しないように）
 */
export type DraftRow = ReadingRow & {
	isDoubted: boolean;
	notes: readonly TableNote[];
	servingSlots: readonly ServingSlot[];
	/** 店舗が確定した料理の種類。推定した候補は、確定するまで入れない */
	category: DishCategoryChoice | null;
	extra: ExtraValues;
};
export type RowEdit = Partial<Pick<DraftRow, "name" | "price" | "section">>;

const SETTLED_BY: Readonly<Record<RowIssue, readonly (keyof RowEdit)[]>> = {
	name_unsure: ["name"],
	price_unsure: ["price"],
	price_missing: ["price"],
	price_digits: ["price"],
	tax_mismatch: ["price"],
	duplicate: ["name", "price"],
};

export const toDraftRow = (
	row: ReadingRow,
	read: Partial<Pick<DraftRow, "notes" | "servingSlots" | "extra">> = {},
): DraftRow => ({
	...row,
	notes: read.notes ?? [],
	servingSlots: read.servingSlots ?? [],
	extra: read.extra ?? {},
	category: null,
	isDoubted: row.issues.length > 0 || (read.notes ?? []).length > 0,
});
export const isWaiting = (row: DraftRow): boolean => row.issues.length > 0 || row.notes.length > 0;
/** 名前を修正しても、価格の確認は残る */
export const editRow = (row: DraftRow, edit: RowEdit): DraftRow => ({
	...row,
	...edit,
	issues: row.issues.filter((issue) => !SETTLED_BY[issue].some((key) => key in edit)),
	notes: row.notes.filter(({ field }) => !(field in edit)),
});
export const confirmRow = (row: DraftRow): DraftRow => ({ ...row, issues: [], notes: [] });

/** 見出しを、読み取った順に */
export const sectionsOf = (rows: readonly DraftRow[]): string[] => [
	...new Set(rows.flatMap((row) => row.section?.trim() || [])),
];

/** 登録する料理。再送しても 2 件にならないよう、ID は読み取った時のものを使い続ける */
export const toNewItems = (
	rows: readonly DraftRow[],
	sectionIds: ReadonlyMap<string, string>,
	/** 料理の種類を確定した料理を公開する。確定していない料理は公開できない */
	isPublishing: boolean,
): NewMenuItem[] =>
	rows.map((row) => ({
		...row.extra,
		id: row.id,
		sectionId: sectionIds.get(row.section?.trim() ?? "") ?? null,
		name: row.name.trim(),
		description: row.description,
		priceAmount: row.price,
		priceNote: row.priceNote,
		priceIncludesTax: row.isTaxIncluded,
		isAlcohol: row.isAlcohol,
		servingSlots: [...row.servingSlots],
		dishCategoryId: row.category?.id ?? null,
		isPublished: isPublishing && row.category !== null,
	}));
