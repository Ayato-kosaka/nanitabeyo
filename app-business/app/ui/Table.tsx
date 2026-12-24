import { ArrowDown, ArrowUp } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { uiMessages } from "./messages";

export type Column<Row> = {
	key: string;
	header: string;
	cell: (row: Row) => ReactNode;
	align?: "left" | "right";
	/** 並べ替えできる列 */
	isSortable?: boolean;
	/** スマホの 1 枚の札で、見出しにする列（1 つだけ） */
	isTitle?: boolean;
	/** スマホでは出さない */
	isHiddenOnPhone?: boolean;
	width?: string;
};
export type Sort = { key: string; direction: "asc" | "desc" };

/**
 * 表。スマホ幅では «1 件 1 枚» に組み替える（横にずらす表を作らない）。
 * 偶数行の色分けはしない。1px の線だけで区切る。
 */
export function Table<Row>({
	caption,
	columns,
	rows,
	rowKey,
	onRowClick,
	rowLabel,
	sort,
	onSortChange,
	empty,
}: {
	/** 読み上げの題。目には見えない */
	caption: string;
	columns: readonly Column<Row>[];
	rows: readonly Row[];
	rowKey: (row: Row) => string;
	onRowClick?: (row: Row) => void;
	/** 行を開くボタンの読み上げ名 */
	rowLabel?: (row: Row) => string;
	sort?: Sort;
	onSortChange?: (sort: Sort) => void;
	empty?: ReactNode;
}) {
	const t = useT(uiMessages);
	if (rows.length === 0 && empty) return <>{empty}</>;
	const title = columns.find((column) => column.isTitle) ?? columns[0]!;
	return (
		<>
			<table className="w-full border-collapse max-md:hidden">
				<caption className="sr-only">{caption}</caption>
				<thead>
					<tr className="border-b border-line-strong">
						{columns.map((column) => {
							const direction = sort?.key === column.key ? sort.direction : null;
							const align = column.align === "right" ? "justify-end text-right" : "justify-start text-left";
							return (
								<th
									key={column.key}
									scope="col"
									style={{ width: column.width }}
									aria-sort={direction ? (direction === "asc" ? "ascending" : "descending") : undefined}
									className="px-3 text-sub font-semibold text-ink-3">
									{column.isSortable && onSortChange ? (
										<button
											type="button"
											onClick={() =>
												onSortChange({ key: column.key, direction: direction === "desc" ? "asc" : "desc" })
											}
											className={cx("flex min-h-tap w-full items-center gap-1", align)}>
											{column.header}
											{direction === "asc" && <ArrowUp aria-label={t("sortAsc")} className="size-3.5" />}
											{direction === "desc" && <ArrowDown aria-label={t("sortDesc")} className="size-3.5" />}
										</button>
									) : (
										<span className={cx("flex min-h-10 items-center", align)}>{column.header}</span>
									)}
								</th>
							);
						})}
					</tr>
				</thead>
				<tbody>
					{rows.map((row) => (
						<tr
							key={rowKey(row)}
							className={cx("relative border-b border-line", onRowClick && "hover-fine:bg-surface-2")}>
							{columns.map((column, index) => (
								<td
									key={column.key}
									className={cx("h-14 px-3 py-2 text-body", column.align === "right" && "text-right")}>
									{onRowClick && index === 0 ? (
										// 行全体を押せるようにしつつ、読み上げとキーボードには 1 つのボタンとして見せる
										<button
											type="button"
											onClick={() => onRowClick(row)}
											aria-label={rowLabel?.(row)}
											className="text-left font-semibold after:absolute after:inset-0 after:content-['']">
											{column.cell(row)}
										</button>
									) : (
										column.cell(row)
									)}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
			<ul aria-label={caption} className="divide-y divide-line border-y border-line md:hidden">
				{rows.map((row) => (
					<li key={rowKey(row)} className="relative py-3">
						<div className="font-semibold">
							{onRowClick ? (
								<button
									type="button"
									aria-label={rowLabel?.(row)}
									onClick={() => onRowClick(row)}
									className="text-left after:absolute after:inset-0 after:content-['']">
									{title.cell(row)}
								</button>
							) : (
								title.cell(row)
							)}
						</div>
						<dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-note">
							{columns
								.filter((column) => column !== title && !column.isHiddenOnPhone)
								.map((column) => (
									<div key={column.key} className="contents">
										<dt className="text-ink-3">{column.header}</dt>
										<dd>{column.cell(row)}</dd>
									</div>
								))}
						</dl>
					</li>
				))}
			</ul>
		</>
	);
}
