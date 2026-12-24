import type { NewMenuItem } from "@shared/contracts/menus";
import type { ReadingRow, RowIssue } from "@shared/domain/menuReading";

/** 登録する前の 1 行。isDoubted は確認した後も変わらない（確認した行が、入力中に別の場所へ動かないように） */
export type DraftRow = ReadingRow & { isDoubted: boolean };
export type RowEdit = Partial<Pick<DraftRow, "name" | "price" | "section">>;

const SETTLED_BY: Readonly<Record<RowIssue, readonly (keyof RowEdit)[]>> = {
	name_unsure: ["name"],
	price_unsure: ["price"],
	price_missing: ["price"],
	price_digits: ["price"],
	tax_mismatch: ["price"],
	duplicate: ["name", "price"],
};

export const toDraftRow = (row: ReadingRow): DraftRow => ({ ...row, isDoubted: row.issues.length > 0 });
export const isWaiting = (row: DraftRow): boolean => row.issues.length > 0;
/** 名前を直しても、価格の確認は残る */
export const editRow = (row: DraftRow, edit: RowEdit): DraftRow => ({
	...row,
	...edit,
	issues: row.issues.filter((issue) => !SETTLED_BY[issue].some((key) => key in edit)),
});
export const confirmRow = (row: DraftRow): DraftRow => ({ ...row, issues: [] });

/** 見出しを、写真に出てきた順に */
export const sectionsOf = (rows: readonly DraftRow[]): string[] => [
	...new Set(rows.flatMap((row) => row.section?.trim() || [])),
];

/** 送り直しても 2 つできないよう、ID は読み取ったときのものを使い続ける */
export const toNewItems = (rows: readonly DraftRow[], sectionIds: ReadonlyMap<string, string>): NewMenuItem[] =>
	rows.map((row) => ({
		id: row.id,
		sectionId: sectionIds.get(row.section?.trim() ?? "") ?? null,
		name: row.name.trim(),
		description: row.description,
		priceAmount: row.price,
		priceNote: row.priceNote,
		priceIncludesTax: row.isTaxIncluded,
		isAlcohol: row.isAlcohol,
	}));
