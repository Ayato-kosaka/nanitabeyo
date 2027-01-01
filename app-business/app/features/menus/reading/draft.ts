import type { DishCategoryChoice } from "@shared/contracts/menus";
import type { ImportedMenuItem, MenuChoice, NoteCode } from "@shared/domain/import";
import type { ServingSlot } from "@shared/domain/menu";
import type { ReadingRow, RowIssue } from "@shared/domain/menuReading";

/** 表の項目ごとの注意。before は表に書かれていた値 */
export type TableNote = { field: string; code: NoteCode; before: string };
/** 表に列がある場合だけ読み取る項目。確認の表には変更の有無を表示し、登録後に料理の編集で変更する */
export type ExtraValues = Pick<
	ImportedMenuItem,
	| "itemId"
	| "nameEn"
	| "descriptionEn"
	| "takeoutPriceAmount"
	| "deliveryPriceAmount"
	| "labels"
	| "isSignature"
	| "sizes"
	| "allergenStatus"
	| "allergens"
	| "mayContain"
	| "isPublished"
>;
export const NO_EXTRA: ExtraValues = {
	itemId: null,
	nameEn: null,
	descriptionEn: null,
	takeoutPriceAmount: null,
	deliveryPriceAmount: null,
	labels: [],
	isSignature: false,
	sizes: [],
	allergenStatus: "unchecked",
	allergens: [],
	mayContain: [],
	isPublished: false,
};
/** 登録済みの料理・ほかの行との重複は、plan.ts が判定する */
export type DraftIssue = Exclude<RowIssue, "duplicate">;
/**
 * 確認の画面での位置。check: 判断が必要な料理 / ready: そのまま登録できる料理 / same: 登録済みの内容と同じ料理。
 * 読み取った時点で決め、入力の途中では変えない（入力中の行が別の場所へ移動しないように）
 */
export type RowPlace = "check" | "ready" | "same";
/** 登録する前の 1 行。写真・文章・ファイルのどれから読み取った料理も同じ形にする */
export type DraftRow = Omit<ReadingRow, "issues"> & {
	issues: readonly DraftIssue[];
	notes: readonly TableNote[];
	/** null は、位置を決める前 */
	place: RowPlace | null;
	/** 読み取り元に書かれていた項目（shared/domain/import の項目名）。無い項目は、登録済みの料理の値を変えない */
	fields: readonly string[];
	/** 書かれていたが、読み取れなかった項目。登録済みの料理では、値を削除しない */
	unread: readonly string[];
	/** 税込か税抜かが、読み取り元に書かれていたか */
	isTaxStated: boolean;
	/** 店舗が確定した料理の種類。推定した候補は、確定するまで入れない */
	category: DishCategoryChoice | null;
	/** 登録済みの料理・ほかの行との関係について、店舗が選択した扱い */
	choice: MenuChoice | null;
	/** 登録済みの料理を更新する前の確認（plan.ts の FollowUp）への回答 */
	answers?: FollowUpAnswers;
	extra: ExtraValues;
};
/** lunch: 以前に登録したランチの価格を使うか（keep）、ディナーと同じ価格にするか（drop） / sizes: サイズを変更しないことを確認した */
export type FollowUpAnswers = { lunch?: "keep" | "drop"; sizes?: "keep" };
export type RowEdit = Partial<Pick<DraftRow, "name" | "price" | "lunchPrice" | "servingSlots" | "section">>;

/** 画面の欄と、表の項目 */
const FIELD_OF = {
	name: "name",
	price: "price",
	lunchPrice: "lunch_price",
	servingSlots: "serving_slots",
	section: "section",
} as const satisfies Record<keyof RowEdit, string>;
const SETTLED_BY: Readonly<Record<DraftIssue, readonly (keyof RowEdit)[]>> = {
	name_unsure: ["name"],
	price_unsure: ["price", "lunchPrice"],
	price_missing: ["price", "lunchPrice"],
	price_digits: ["price", "lunchPrice"],
	tax_mismatch: ["price", "lunchPrice"],
};

type ReadValues = Partial<Pick<DraftRow, "notes" | "fields" | "unread" | "isTaxStated" | "extra">>;
/** 写真・文章では、書かれていた項目だけを fields に入れる */
const fieldsIn = (row: ReadingRow): string[] => [
	"name",
	"price",
	...(row.section === null ? [] : ["section"]),
	...(row.description === null ? [] : ["description"]),
	...(row.lunchPrice === null ? [] : ["lunch_price"]),
	...(row.servingSlots.length === 0 ? [] : ["serving_slots"]),
	...(row.priceNote === null ? [] : ["price_note"]),
];
export const toDraftRow = (row: ReadingRow, read: ReadValues = {}): DraftRow => ({
	...row,
	issues: row.issues.filter((issue): issue is DraftIssue => issue !== "duplicate"),
	notes: read.notes ?? [],
	place: null,
	fields: read.fields ?? fieldsIn(row),
	unread: read.unread ?? (row.issues.includes("price_missing") ? ["price"] : []),
	isTaxStated: read.isTaxStated ?? false,
	category: null,
	choice: null,
	extra: read.extra ?? NO_EXTRA,
});
/** 読み取りの内容の確認が残っているか */
export const isWaiting = (row: DraftRow): boolean => row.issues.length > 0 || row.notes.length > 0;
/** 名前を修正しても、価格の確認は残る。料理名を変更すると、比べる料理が変わるため、扱いを選択し直す */
export const editRow = (row: DraftRow, edit: RowEdit): DraftRow => {
	const keys = Object.keys(edit) as (keyof RowEdit)[];
	const fields: readonly string[] = keys.map((key) => FIELD_OF[key]);
	return {
		...row,
		...edit,
		choice: "name" in edit ? null : row.choice,
		answers: undefined,
		fields: [...new Set([...row.fields, ...fields])],
		unread: row.unread.filter((field) => !fields.includes(field)),
		issues: row.issues.filter((issue) => !SETTLED_BY[issue].some((key) => keys.includes(key))),
		notes: row.notes.filter(({ field }) => !fields.includes(field)),
	};
};
export const confirmRow = (row: DraftRow): DraftRow => ({ ...row, issues: [], notes: [] });
/** すべての行に同じ時間帯を設定する。終日は、時間帯の指定を外した状態とし、登録済みの料理の時間帯を変えない */
export const withSlots = (row: DraftRow, servingSlots: readonly ServingSlot[]): DraftRow => ({
	...editRow(row, { servingSlots }),
	fields: [
		...row.fields.filter((field) => field !== "serving_slots"),
		...(servingSlots.length === 0 ? [] : ["serving_slots"]),
	],
});

export const isLunchOnly = ({ servingSlots }: Pick<DraftRow, "servingSlots">) =>
	servingSlots.length === 1 && servingSlots[0] === "lunch";
/** 価格の欄に表示する値の保存先。ランチだけの料理で、ランチの価格を読み取っていれば、その価格を使う */
export const priceKeyOf = (row: DraftRow): "price" | "lunchPrice" =>
	isLunchOnly(row) && row.lunchPrice !== null ? "lunchPrice" : "price";
/** ランチの価格だけがあり、ディナーの価格が無い。1 品では登録できない */
export const lacksDinner = (row: DraftRow): boolean =>
	row.servingSlots.length !== 1 && row.price === null && row.lunchPrice !== null;

/** 取り込みの計画（shared/domain/import）に渡す形。choice は、計画で使う店舗の選択 */
export function recordOf(row: DraftRow, choice: MenuChoice | null): ImportedMenuItem {
	const servingSlots = choice === "lunch" ? (["lunch"] as const) : row.servingSlots;
	const isSingle = servingSlots.length === 1;
	const price = row[choice === "lunch" ? "price" : priceKeyOf(row)];
	return {
		...row.extra,
		sectionName: row.section?.trim() || null,
		name: row.name.trim(),
		description: row.description,
		priceAmount: price,
		lunchPriceAmount: isSingle || row.lunchPrice === price ? null : row.lunchPrice,
		priceIncludesTax: row.isTaxStated ? row.isTaxIncluded : null,
		priceNote: row.priceNote,
		isAlcohol: row.isAlcohol,
		allergenCandidates: [],
		servingSlots,
		sortOrder: 0,
	};
}

/** 見出しを、読み取った順に */
export const sectionsOf = (rows: readonly Pick<DraftRow, "section">[]): string[] => [
	...new Set(rows.flatMap((row) => row.section?.trim() || [])),
];
