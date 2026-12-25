import { permissionFor } from "@shared/domain/ledger/commands";
import { isBooked } from "@shared/domain/ledger/calendar";
import { isFromMedia, minuteOf, reservationsOfDay } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { availableActions, type ReservationAction } from "@shared/domain/reservationStatus";
import { Lock } from "lucide-react";
import { memo, useMemo } from "react";
import { cx } from "../../lib/cx";
import { defineMessages, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatMinute } from "../../lib/time";
import { useUnsent, type UnsentKind } from "../../offline";
import { actionMessages } from "../../offline/commandText";
import { Button, EmptyState } from "../../ui";
import { ledgerMessages, sourceMessages } from "./messages";
import { nameClass, tagClass, visualStatusOf, type VisualStatus } from "./statusStyle";
import { tableNames } from "./tableSet";
import { useGuestLabel } from "./useGuestLabel";
import { useStatusText } from "./useStatusText";

export const LIST_FILTERS = ["active", "seated", "done", "gone", "all"] as const;
export type ListFilter = (typeof LIST_FILTERS)[number];

export const listMessages = defineMessages(
	{
		all: "すべて",
		active: "来店前・着席中",
		seated: "着席中",
		done: "退店済み",
		gone: "キャンセル・無断キャンセル",
		filter: "絞り込み",
		search: "お名前・電話番号・予約番号",
		nothingFound: "該当する予約はありません",
		nothingFoundBody: "絞り込みを「すべて」に戻すか、別の条件で検索してください。",
		emptyDay: "この日の予約はありません",
		emptyDayBody: "電話で受けた予約は「予約を登録する」から登録できます。",
		periodTotal: "{groups}組 {covers}名",
		apart: "（ほか{parts}）",
		apartHold: "仮予約 {total}",
		apartGone: "キャンセル {total}",
		otherHours: "営業時間外",
		list: "予約の一覧",
		openOf: "{name}の詳細を表示する",
	},
	{
		all: "All",
		active: "Upcoming & seated",
		seated: "Seated",
		done: "Left",
		gone: "Cancelled",
		search: "Name, phone, code",
		periodTotal: "{groups} groups, {covers} guests",
		apart: " (plus {parts})",
		apartHold: "on hold {total}",
		apartGone: "cancelled {total}",
	},
);

/** 一覧でその場で押せる 1 つ。迷わせないように、いちばん多い手だけを出す */
const QUICK: Partial<Record<Reservation["status"], ReservationAction>> = {
	requested: "confirm",
	confirmed: "seat",
	seated: "leave",
	paid: "leave",
	cancelled: "restore",
	no_show: "undo_no_show",
};

const FILTER_OF: Record<ListFilter, readonly Reservation["status"][]> = {
	active: ["hold", "requested", "confirmed", "seated", "paid"],
	seated: ["seated", "paid"],
	done: ["left"],
	gone: ["cancelled", "no_show"],
	all: ["hold", "requested", "confirmed", "seated", "paid", "left", "cancelled", "no_show"],
};

export function countByFilter(state: LedgerState): Record<ListFilter, number> {
	const rows = reservationsOfDay(state);
	return Object.fromEntries(
		LIST_FILTERS.map((key) => [
			key,
			// 仮予約は一覧には出すが、予約の件数には数えない（題の横の組数・ホーム・カレンダーと同じ数え方）
			rows.filter((row) => FILTER_OF[key].includes(row.status) && (key === "all" || row.status !== "hold")).length,
		]),
	) as Record<ListFilter, number>;
}

const plain = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[\s-]/g, "");

/** 名前・電話の一部・予約番号で探す。電話は 0 から始まる形でも引ける */
export function searchReservations(rows: readonly Reservation[], query: string): readonly Reservation[] {
	const text = plain(query);
	if (text === "") return rows;
	const digits = /^\d+$/.test(text) ? text.replace(/^0/, "") : null;
	return rows.filter(
		(row) =>
			(row.guestName && plain(row.guestName).includes(text)) ||
			plain(row.code).includes(text) ||
			(digits && digits.length >= 3 && row.guestPhoneE164?.includes(digits)) ||
			row.tags.some((tag) => plain(tag).includes(text)),
	);
}

type Group = { key: string; title: string; rows: Reservation[] };

function groupByPeriod(state: LedgerState, rows: readonly Reservation[], otherTitle: string): Group[] {
	const names = new Map(state.periods.map((period) => [period.id, period.name]));
	const groups: Group[] = [];
	for (const row of rows) {
		const key = row.servicePeriodId && names.has(row.servicePeriodId) ? row.servicePeriodId : "other";
		const last = groups.at(-1);
		if (last?.key === key) last.rows.push(row);
		else groups.push({ key, title: names.get(key) ?? otherTitle, rows: [row] });
	}
	return groups;
}

/** 時刻の順に 1 行 1 件。取り消した予約・来なかった予約もここで見る */
export function ReservationList({
	state,
	nowMs,
	filter,
	query,
	selectedId,
	onOpen,
	onAct,
	onReset,
}: {
	state: LedgerState;
	nowMs: number | null;
	filter: ListFilter;
	query: string;
	selectedId: string | null;
	onOpen: (id: string) => void;
	onAct: (reservation: Reservation, action: ReservationAction) => void;
	/** 絞り込みを外す */
	onReset: () => void;
}) {
	const t = useT(listMessages);
	const { canPress } = useStore();
	const unsent = useUnsent();
	const statusText = useStatusText();
	const all = useMemo(() => reservationsOfDay(state).filter((row) => row.status !== "deleted"), [state]);
	const groups = useMemo(() => {
		// 探している人は、取り消した予約かどうかを知らない。言葉で探すときは全部から引く
		const rows = query.trim()
			? searchReservations(all, query)
			: all.filter((row) => FILTER_OF[filter].includes(row.status));
		return groupByPeriod(state, rows, t("otherHours"));
	}, [all, state, filter, query, t]);

	if (all.length === 0) return <EmptyState title={t("emptyDay")} body={t("emptyDayBody")} />;
	if (groups.length === 0) {
		return (
			<EmptyState
				title={t("nothingFound")}
				body={t("nothingFoundBody")}
				action={<Button onClick={onReset}>{t("all")}</Button>}
			/>
		);
	}
	const countOf = (rows: readonly Reservation[]) =>
		t("periodTotal", { groups: rows.length, covers: rows.reduce((sum, row) => sum + row.partySize, 0) });
	/** 予約の組数と人数。仮予約とキャンセルは、行には出すが合計に含めず、括弧の中に分けて書く */
	const totalOf = (rows: readonly Reservation[]) => {
		const booked = rows.filter((row) => isBooked(row.status));
		if (booked.length === 0) return countOf(rows);
		const hold = rows.filter((row) => row.status === "hold");
		const gone = rows.filter((row) => row.status === "cancelled" || row.status === "no_show");
		const parts = [
			hold.length > 0 && t("apartHold", { total: countOf(hold) }),
			gone.length > 0 && t("apartGone", { total: countOf(gone) }),
		].filter(Boolean);
		return countOf(booked) + (parts.length > 0 ? t("apart", { parts: parts.join("・") }) : "");
	};
	const quickOf = (row: Reservation): ReservationAction | null => {
		const action = QUICK[row.status];
		if (!action || !canPress(permissionFor({ type: "reservation.action", id: row.id, action }))) return null;
		const isAllowed = availableActions({
			status: row.status,
			startAtMs: row.startMs,
			nowMs: nowMs ?? row.startMs,
			isFromMedia: isFromMedia(row),
		}).includes(action);
		// これからの日の «着席する» は、押し間違いにしかならない
		return isAllowed && (action !== "seat" || nowMs !== null) ? action : null;
	};
	return (
		<div aria-label={t("list")} role="region" className="@container bg-surface pb-24">
			{groups.map((group, index) => (
				<section key={`${group.key}:${index}`} aria-label={group.title}>
					<h2 className="sticky top-0 z-10 flex h-9 items-center gap-3 border-b border-line bg-surface-2 px-4 text-note font-bold">
						{group.title}
						<span className="font-normal text-ink-3">{totalOf(group.rows)}</span>
					</h2>
					<ul>
						{group.rows.map((row) => (
							<Row
								key={row.id}
								row={row}
								time={formatMinute(minuteOf(state, row.startMs))}
								tables={tableNames(
									state,
									(state.seats[row.id] ?? []).map((seat) => seat.tableId),
								)}
								courses={(state.courseLines[row.id] ?? []).map((line) => line.name).join("・")}
								status={visualStatusOf(row, nowMs ?? 0, state.settings).status}
								statusText={statusText(row, nowMs ?? 0, state.settings)}
								quick={quickOf(row)}
								isSelected={row.id === selectedId}
								unsent={unsent.get(row.id)}
								onOpen={onOpen}
								onAct={onAct}
							/>
						))}
					</ul>
				</section>
			))}
		</div>
	);
}

const Row = memo(function Row({
	row,
	time,
	tables,
	courses,
	status,
	statusText,
	quick,
	isSelected,
	unsent,
	onOpen,
	onAct,
}: {
	row: Reservation;
	time: string;
	tables: string;
	courses: string;
	status: VisualStatus;
	statusText: string;
	quick: ReservationAction | null;
	isSelected: boolean;
	unsent?: UnsentKind;
	onOpen: (id: string) => void;
	onAct: (reservation: Reservation, action: ReservationAction) => void;
}) {
	const t = useT(ledgerMessages);
	const list = useT(listMessages);
	const source = useT(sourceMessages);
	const action = useT(actionMessages);
	const name = useGuestLabel()(row);
	const isGone = status === "cancelled" || status === "no_show";
	const facts = [...new Set([courses, ...row.tags, row.occasion])].filter(Boolean).join("・");
	return (
		<li
			data-row={row.id}
			className={cx(
				"relative grid min-h-14 grid-cols-[56px_minmax(0,1fr)_auto] items-center gap-x-3 border-b border-line px-4 py-1.5",
				"@min-[640px]:grid-cols-[56px_minmax(0,1fr)_44px_minmax(56px,104px)_88px_132px]",
				"@min-[880px]:grid-cols-[56px_minmax(0,1fr)_44px_minmax(56px,120px)_104px_88px_132px]",
				isSelected ? "bg-surface-2" : "hover-fine:bg-surface-2",
			)}>
			<span className={cx("text-section font-bold tabular-nums", isGone && "text-ink-3")}>{time}</span>
			<div className="min-w-0">
				<button
					type="button"
					aria-label={list("openOf", { name })}
					aria-pressed={isSelected}
					onClick={() => onOpen(row.id)}
					// 行のどこを押しても開くように、押す所を行いっぱいに広げる
					className="flex max-w-full items-center gap-1.5 text-left after:absolute after:inset-0">
					{row.lockKind !== "none" && !isGone && status !== "left" && (
						<Lock aria-label={t("locked")} className="size-3.5 shrink-0" strokeWidth={2.5} />
					)}
					<span
						className={cx(
							"min-w-0 leading-snug font-bold @min-[640px]:truncate",
							isGone && "text-ink-3",
							nameClass(status),
						)}>
						{name}
					</span>
				</button>
				<p className="flex flex-wrap items-center gap-x-2 text-note text-ink-3">
					<span className="@min-[640px]:hidden">
						{t("party", { n: row.partySize })}・{tables || (isGone ? statusText : t("unassigned"))}
					</span>
					{quick && !isGone && <span className="font-semibold text-ink-2 @min-[640px]:hidden">{statusText}</span>}
					{row.allergies.length > 0 && (
						<span className="rounded-[3px] border border-allergy bg-allergy-bg px-1 text-sub font-bold text-allergy">
							{t("allergyLabel", { items: row.allergies.join("・") })}
						</span>
					)}
					{unsent && (
						<span className="rounded-[3px] border border-line-strong px-1 text-sub font-bold text-ink-2">
							{t(unsent === "new" ? "unsentNew" : "unsentChanged")}
						</span>
					)}
					{facts && <span className="truncate @max-[639px]:hidden">{facts}</span>}
				</p>
			</div>
			<span className="font-semibold @max-[639px]:hidden">{t("party", { n: row.partySize })}</span>
			<span className={cx("truncate font-semibold @max-[639px]:hidden", !tables && !isGone && "text-warn")}>
				{tables || (isGone ? "" : t("unassigned"))}
			</span>
			<span className="truncate text-note text-ink-3 @max-[879px]:hidden">{source(row.source)}</span>
			<span className={cx(quick && "@max-[639px]:hidden")}>
				<StatusTag status={status} text={statusText} />
			</span>
			{quick && (
				<Button className="relative z-1 px-3 @min-[640px]:justify-self-end" onClick={() => onAct(row, quick)}>
					{quick === "leave" || quick === "seat" || quick === "confirm" ? action(quick) : t("restoreShort")}
				</Button>
			)}
		</li>
	);
});

/** ステータスのラベル。ほかのラベル（ui/Badge）と同じ高さと角丸 */
export const StatusTag = ({ status, text }: { status: VisualStatus; text: string }) => (
	<span
		className={cx(
			"inline-flex min-h-[22px] items-center rounded-s px-2 text-sub whitespace-nowrap",
			tagClass[status],
			nameClass(status),
		)}>
		{text}
	</span>
);
