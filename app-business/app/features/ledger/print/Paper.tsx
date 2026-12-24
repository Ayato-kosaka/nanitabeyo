import { tableIdsOf } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import type { ReactNode } from "react";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { formatPhone } from "../../../lib/phone";
import { formatDate, formatDateShort, formatTime } from "../../../lib/time";
import type { NoteItem } from "../../../offline";
import { tableNames } from "../tableSet";
import { ledgerMessages } from "../messages";
import { useGuestLabel } from "../useGuestLabel";
import { printMessages } from "./messages";
import { paperRows, paperTotals, type PaperKind } from "./sheet";

/** A4 縦を 96dpi で表した幅 */
export const PAPER_WIDTH = 794;
const BLANK_ROWS = 8;
const cell = "border border-line-strong px-1.5 py-[3px] align-top";

/** A4 縦の 1 枚。画面の見本と紙は同じ物 */
export function Paper({
	state,
	kind,
	periodId,
	notes,
	nowMs,
	storeName,
	hasPhone,
	hasBlank,
	zoom,
}: {
	state: LedgerState;
	kind: PaperKind;
	periodId: string | null;
	notes: readonly NoteItem[];
	nowMs: number;
	storeName: string;
	hasPhone: boolean;
	hasBlank: boolean;
	/** 画面の見本を縮める倍率 */
	zoom: number;
}) {
	const t = useT(printMessages);
	const rows = paperRows(state, kind, periodId);
	const totals = paperTotals(state, rows);
	const { timeZone, serviceDate, settings } = state;
	const time = (ms: number) => formatTime(ms, timeZone, settings.dayEndHour);
	const period = state.periods.find((one) => one.id === periodId)?.name;
	const printed = `${formatDateShort(new Date(nowMs).toLocaleDateString("sv-SE", { timeZone }))} ${new Date(
		nowMs,
	).toLocaleTimeString("ja-JP", { timeZone, hour: "2-digit", minute: "2-digit" })}`;
	const columns = COLUMNS[kind].filter((column) => column !== "tel" || hasPhone);
	return (
		<article
			data-paper
			data-testid="paper"
			style={{ width: PAPER_WIDTH, zoom }}
			className="rounded-m border border-line bg-surface p-9 text-[12px] leading-tight text-ink">
			<header className="flex items-end justify-between gap-4 pb-2">
				<div className="min-w-0">
					<p className="truncate text-ink-2">
						{storeName}
						{period && ` ${period}`}
					</p>
					<h2 className="text-[19px] font-bold">{t("paperTitle", { date: formatDate(serviceDate), kind: t(kind) })}</h2>
				</div>
				<p className="shrink-0 text-right">
					<span className="block text-[17px] font-bold">
						{t("summary", { groups: totals.groups, covers: totals.covers })}
					</span>
					<span className="text-ink-2">{t("printed", { when: printed })}</span>
				</p>
			</header>
			{(totals.courses.length > 0 || totals.allergies > 0) && (
				<p className="border-t border-line-strong py-1.5">
					{[
						totals.allergies > 0 && t("allergies", { n: totals.allergies }),
						...totals.courses.map((course) => t("courseLine", { name: course.name, n: course.count })),
					]
						.filter(Boolean)
						.join("　")}
				</p>
			)}
			{notes.some((note) => note.body) && (
				<section className="border-t border-line-strong py-1.5">
					<h3 className="font-bold">{t("notes")}</h3>
					<ul>
						{notes.map(
							(note) =>
								note.body && (
									<li key={note.id} className="whitespace-pre-wrap">
										・{note.body}
									</li>
								),
						)}
					</ul>
				</section>
			)}
			{rows.length > 0 && (
				<table className="w-full border-collapse">
					<Head columns={columns} />
					<tbody>
						{rows.map((row) => (
							<tr key={row.id} className="break-inside-avoid">
								{columns.map((column) => (
									<td key={column} className={cx(cell, STYLES[column])}>
										<CellBody column={column} state={state} row={row} kind={kind} time={time} />
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			)}
			{hasBlank && (
				<section className="break-inside-avoid pt-3">
					<h3 className="pb-1 font-bold">{t("blankTitle")}</h3>
					<table className="w-full border-collapse">
						<Head columns={columns} />
						<tbody>
							{Array.from({ length: BLANK_ROWS }, (_, index) => (
								<tr key={index}>
									{columns.map((column) => (
										<td key={column} className={cx(cell, STYLES[column], "h-7")} />
									))}
								</tr>
							))}
						</tbody>
					</table>
				</section>
			)}
			{kind !== "kitchen" && <p className="pt-2 text-[12px] text-ink-2">{t("privacy")}</p>}
		</article>
	);
}

type Column = "time" | "table" | "name" | "party" | "tel" | "care" | "request" | "check" | "served";
const COLUMNS: Record<PaperKind, readonly Column[]> = {
	front: ["check", "time", "name", "party", "table", "tel", "care"],
	hall: ["table", "time", "name", "party", "care", "check"],
	kitchen: ["time", "party", "table", "request", "served"],
};
const STYLES: Record<Column, string> = {
	time: "w-px min-w-14 whitespace-nowrap",
	table: "w-14 font-bold",
	name: "w-40",
	party: "w-px min-w-14 whitespace-nowrap",
	tel: "w-px min-w-28 whitespace-nowrap",
	care: "",
	request: "",
	check: "w-10",
	served: "w-24",
};

function Head({ columns }: { columns: readonly Column[] }) {
	const t = useT(printMessages);
	return (
		// 2 枚目以降の先頭にも見出しが付く
		<thead className="table-header-group">
			<tr>
				{columns.map((column) => (
					<th
						key={column}
						scope="col"
						className={cx(cell, STYLES[column], "bg-surface-2 text-left text-[12px] font-bold")}>
						{t(column)}
					</th>
				))}
			</tr>
		</thead>
	);
}

function CellBody({
	column,
	state,
	row,
	kind,
	time,
}: {
	column: Column;
	state: LedgerState;
	row: Reservation;
	kind: PaperKind;
	time: (ms: number) => string;
}): ReactNode {
	const t = useT(printMessages);
	const shared = useT(ledgerMessages);
	const guestLabel = useGuestLabel();
	switch (column) {
		case "time":
			return (
				<>
					<span className="text-[14px] leading-none font-bold">{time(row.startMs)}</span>
					{kind === "hall" && <span className="text-[12px] text-ink-2">{t("until", { time: time(row.endMs) })}</span>}
				</>
			);
		case "table":
			return tableNames(state, tableIdsOf(state, row.id)) || shared("unassigned");
		case "name":
			return <span className="font-semibold [overflow-wrap:anywhere]">{guestLabel(row)}</span>;
		case "party":
			return (
				<>
					{t("party1", { n: row.partySize })}
					{row.childCount > 0 && (
						<span className="block text-[12px] text-ink-2">{t("withChildren", { n: row.childCount })}</span>
					)}
				</>
			);
		case "tel":
			return row.guestPhoneE164 && formatPhone(row.guestPhoneE164);
		case "care":
		case "request": {
			const courses = (state.courseLines[row.id] ?? []).map((line) =>
				t("courseLine", { name: line.name, n: line.quantity }),
			);
			const lines = [...courses, row.occasion, row.guestRequest, row.staffNote].filter(Boolean);
			return (
				<>
					{row.allergies.length > 0 && (
						<strong className="block border border-ink px-1">
							{t("allergyMark", { items: row.allergies.join("・") })}
						</strong>
					)}
					{lines.length > 0 && <span className="[overflow-wrap:anywhere]">{lines.join(" / ")}</span>}
				</>
			);
		}
		case "check":
			return <span aria-hidden className="block size-3.5 border border-ink" />;
		case "served":
			return null;
	}
}
