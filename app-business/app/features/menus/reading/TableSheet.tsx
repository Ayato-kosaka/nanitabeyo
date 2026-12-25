import { IMPORT_FIELDS } from "@shared/domain/import";
import type { TaxToday } from "@shared/domain/menu";
import { useMemo, useState } from "react";
import { useT } from "../../../lib/i18n";
import { Button, Field, FormStack, Notice, Select, Sheet } from "../../../ui";
import { assignField } from "../../store-setup/import/ColumnsStep";
import type { DraftRow } from "./draft";
import { readingMessages } from "./messages";
import { openTable, rowsOfTable, type OpenedTable, type RowsContext } from "./sources";
import type { Sheet as WorkbookSheet } from "./xlsx";

export type PickedTable = {
	id: string;
	name: string;
	/** 表計算のシートが複数ある場合の一覧。1 つ以下なら空 */
	sheets: readonly WorkbookSheet[];
	content: Uint8Array | string;
	opened: OpenedTable;
};

const UNUSED = "-";
const HEADER_ROWS = 10;
/** 登録の画面で決める項目と、ほかの店舗の書き出しにだけある番号は、選択肢に含めない */
const HIDDEN_FIELDS: readonly string[] = ["item_id", "is_hidden", "is_visible", "extra"];
const FIELDS = IMPORT_FIELDS.menus.filter(({ id }) => !HIDDEN_FIELDS.includes(id));

/** 表のファイル・貼り付けた表の、列と項目の対応を確認する */
export function TableSheet({
	picked,
	tax,
	onAdd,
	onClose,
}: {
	picked: PickedTable;
	tax: TaxToday;
	onAdd: (read: (context: RowsContext) => DraftRow[], note: string | undefined) => void;
	onClose: () => void;
}) {
	const t = useT(readingMessages);
	const [content, setContent] = useState(picked.content);
	const [headerRowNo, setHeaderRowNo] = useState<number | null | undefined>(undefined);
	const [opened, setOpened] = useState(picked.opened);
	const [columns, setColumns] = useState(picked.opened.columns);
	const [sheetNo, setSheetNo] = useState(
		Math.max(
			0,
			picked.sheets.findIndex(({ text }) => text === picked.content),
		),
	);
	// 件数の表示用に読み取る。重複の判定は、追加する時に確認の表の内容と合わせて行う
	const read = useMemo(
		() => rowsOfTable(opened.table, columns, { page: 0, tax, known: [] }),
		[columns, opened.table, tax],
	);
	const reopen = (next: Uint8Array | string, header: number | null | undefined) => {
		const result = openTable(next, header);
		if (!result.ok) return;
		setContent(next);
		setHeaderRowNo(header);
		setOpened(result.opened);
		setColumns(result.opened.columns);
	};
	const { table } = opened;
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={picked.name}
			footer={
				<Button
					variant="primary"
					disabledReason={read.isNameMissing ? t("tableNoName") : read.rows.length === 0 ? t("tableNothing") : null}
					onClick={() =>
						onAdd(
							(context) => rowsOfTable(opened.table, columns, context).rows,
							read.skipped > 0 ? t("tableSkipped", { n: read.skipped }) : undefined,
						)
					}>
					{t("tableAdd", { n: read.rows.length })}
				</Button>
			}>
			<FormStack>
				<p className="text-body text-ink-2">{t("tableBody")}</p>
				{read.needsTaxAnswer && <Notice tone="warn">{t("tableTax")}</Notice>}
				{read.skipped > 0 && <Notice tone="warn">{t("tableSkipped", { n: read.skipped })}</Notice>}
				{picked.sheets.length > 1 && (
					<Field label={t("tableSheet")}>
						<Select
							value={String(sheetNo)}
							options={picked.sheets.map(({ name }, index) => ({ value: String(index), label: name }))}
							onChange={(value) => {
								setSheetNo(Number(value));
								reopen(picked.sheets[Number(value)].text, undefined);
							}}
						/>
					</Field>
				)}
				<ul className="divide-y divide-line border-y border-line">
					{columns.map((column) => {
						const header = column.header || t("tableColumn", { n: column.index + 1 });
						const field = FIELDS.some(({ id }) => id === column.field) ? column.field! : UNUSED;
						return (
							<li key={column.index} className="flex flex-col gap-1.5 py-3">
								<p className="text-body font-semibold [overflow-wrap:anywhere]">{header}</p>
								<p className="truncate text-note text-ink-3">{column.samples.join(" ／ ") || t("tableNoSample")}</p>
								<Select
									aria-label={header}
									value={field}
									options={[
										{ value: UNUSED, label: t("tableUnused") },
										...FIELDS.map(({ id, label }) => ({ value: id, label })),
									]}
									onChange={(value) =>
										setColumns((all) =>
											assignField(
												all.map((one) => ({ ...one, isUnsure: false })),
												column.index,
												value === UNUSED ? null : value,
											),
										)
									}
								/>
							</li>
						);
					})}
				</ul>
				<Field label={t("tableHeader")}>
					<Select
						value={headerRowNo === undefined ? "auto" : String(headerRowNo ?? "none")}
						options={[
							{
								value: "auto",
								label: `${t("tableHeaderAuto")}（${table.headerRowNo === null ? t("tableHeaderNone") : t("tableHeaderAt", { n: table.headerRowNo })}）`,
							},
							{ value: "none", label: t("tableHeaderNone") },
							...Array.from({ length: HEADER_ROWS }, (_, index) => ({
								value: String(index + 1),
								label: t("tableHeaderAt", { n: index + 1 }),
							})),
						]}
						onChange={(value) =>
							reopen(content, value === "auto" ? undefined : value === "none" ? null : Number(value))
						}
					/>
				</Field>
			</FormStack>
		</Sheet>
	);
}
