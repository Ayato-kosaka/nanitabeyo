import { ArrowDown, ArrowUp } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { uiMessages } from "./messages";
import { FRAME, useSurface } from "./surface";

export type Column<Row> = {
	key: string;
	header: string;
	cell: (row: Row) => ReactNode;
	align?: "left" | "right";
	/** 並べ替えできる列 */
	isSortable?: boolean;
	/** スマホの 1 枚の札で、見出しにする列（1 つだけ） */
	isTitle?: boolean;
	/** スマホで、見出しの上に 1 行で置く列（2 つ並ぶことのある種別のラベル） */
	isLead?: boolean;
	/** スマホで、見出しの右端に置く列（種別・状態のラベル） */
	isCorner?: boolean;
	/** スマホで、札の下端に項目名なしで置く列（操作のボタン） */
	isAction?: boolean;
	/** スマホでは出さない */
	isHiddenOnPhone?: boolean;
	/** iPad では出さない（ほかの列に同じ値を書く） */
	isHiddenOnTablet?: boolean;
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
	groupOf,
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
	/** 行を区分に分けるときの小見出し。前の行と違う値になった所に出す（行は区分の順に並べて渡す） */
	groupOf?: (row: Row) => string;
	empty?: ReactNode;
}) {
	const t = useT(uiMessages);
	const surface = useSurface();
	if (rows.length === 0 && empty) return <>{empty}</>;
	const title = columns.find((column) => column.isTitle) ?? columns[0]!;
	const lead = columns.find((column) => column.isLead);
	const corner = columns.find((column) => column.isCorner);
	const action = columns.find((column) => column.isAction);
	const details = columns.filter(
		(column) => ![title, lead, corner, action].includes(column) && !column.isHiddenOnPhone,
	);
	const groups = rows.map((row) => groupOf?.(row));
	const isGroupStart = (index: number) => groups[index] !== undefined && groups[index] !== groups[index - 1];
	return (
		<div
			data-flush={surface === "panel" || undefined}
			className={cx("min-w-0", surface === "page" && cx(FRAME, "overflow-hidden"))}>
			<table className="w-full border-collapse text-data max-md:hidden">
				<caption className="sr-only">{caption}</caption>
				<thead>
					<tr className="border-b border-line bg-canvas">
						{columns.map((column) => {
							const direction = sort?.key === column.key ? sort.direction : null;
							const align = column.align === "right" ? "justify-end text-right" : "justify-start text-left";
							return (
								<th
									key={column.key}
									scope="col"
									style={{ width: column.width }}
									aria-sort={direction ? (direction === "asc" ? "ascending" : "descending") : undefined}
									className={cx(
										"px-3 text-sub font-medium whitespace-nowrap text-ink-3 first:pl-[18px] last:pr-[18px]",
										column.isHiddenOnTablet && "max-xl:hidden",
									)}>
									{column.isSortable && onSortChange ? (
										<button
											type="button"
											onClick={() =>
												onSortChange({ key: column.key, direction: direction === "desc" ? "asc" : "desc" })
											}
											className={cx("flex min-h-10 w-full items-center gap-1 pointer-coarse:min-h-tap", align)}>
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
					{rows.map((row, rowIndex) => [
						isGroupStart(rowIndex) && (
							<tr key={`group-${groups[rowIndex]}`} className="border-b border-line-row">
								<th
									scope="colgroup"
									colSpan={columns.length}
									className="h-9 px-[18px] text-left text-sub font-bold text-ink-2">
									{groups[rowIndex]}
								</th>
							</tr>
						),
						<tr
							key={rowKey(row)}
							className={cx("relative border-b border-line-row last:border-b-0", onRowClick && "hover-fine:bg-quiet")}>
							{columns.map((column, index) => (
								<td
									key={column.key}
									className={cx(
										"h-[49px] px-3 py-2.5 leading-5 first:pl-[18px] last:pr-[18px]",
										column.align === "right" && "text-right tabular-nums",
										column.isHiddenOnTablet && "max-xl:hidden",
									)}>
									{onRowClick && index === 0 ? (
										// 行全体を押せるようにしつつ、読み上げとキーボードには 1 つのボタンとして見せる
										<button
											type="button"
											onClick={() => onRowClick(row)}
											aria-label={rowLabel?.(row)}
											className="text-left font-medium after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-link">
											{column.cell(row)}
										</button>
									) : (
										column.cell(row)
									)}
								</td>
							))}
						</tr>,
					])}
				</tbody>
			</table>
			<ul
				aria-label={caption}
				className={cx("divide-y divide-line-row md:hidden", surface === "plain" && "border-y border-line-row")}>
				{rows.map((row, rowIndex) => (
					<li key={rowKey(row)} className={cx("relative py-3", surface !== "plain" && "px-4")}>
						{isGroupStart(rowIndex) && <p className="mb-3 text-sub font-bold text-ink-2">{groups[rowIndex]}</p>}
						{lead && <div className="mb-1.5">{lead.cell(row)}</div>}
						<div className="flex items-start justify-between gap-3">
							<div className="min-w-0 font-semibold">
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
							{corner?.cell(row)}
						</div>
						<div className="mt-1 flex items-center justify-between gap-3">
							<dl className="grid min-w-0 flex-1 grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-note">
								{details.map((column) => (
									<div key={column.key} className="contents">
										{/* 項目が 1 つなら、項目名に幅を使わずに値を書く */}
										<dt className={details.length === 1 ? "sr-only" : "whitespace-nowrap text-ink-3"}>
											{column.header}
										</dt>
										<dd className={cx(details.length === 1 && "col-span-2")}>{column.cell(row)}</dd>
									</div>
								))}
							</dl>
							{action && <div className="relative shrink-0 empty:hidden">{action.cell(row)}</div>}
						</div>
					</li>
				))}
			</ul>
		</div>
	);
}
