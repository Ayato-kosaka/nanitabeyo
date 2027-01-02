import { permissionFor } from "@shared/domain/ledger/commands";
import { headcountOf, isBooked, isWalkIn } from "@shared/domain/ledger/calendar";
import { isFromMedia, minuteOf, reservationsOfDay } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { availableActions, type ReservationAction } from "@shared/domain/reservationStatus";
import { Lock } from "lucide-react";
import { memo, useMemo } from "react";
import { cx } from "../../lib/cx";
import { defineMessages, useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDate, formatMinute } from "../../lib/time";
import { useUnsent, type UnsentKind } from "../../offline";
import { actionMessages } from "../../offline/commandText";
import { Button, EmptyState } from "../../ui";
import { AllergyTag } from "./AllergyTag";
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
		emptyDay: "{date}の予約はありません",
		emptyDayBody: "電話で受けた予約は「予約を登録する」から登録できます。",
		periodTotal: "{groups}組 {covers}名",
		apart: "（ほか{parts}）",
		apartWalkIn: "ウォークイン {total}",
		apartHold: "仮予約 {total}",
		apartGone: "キャンセル {total}",
		otherHours: "営業時間外",
		list: "予約の一覧",
		colTime: "時刻",
		colName: "お名前",
		colParty: "人数",
		colTables: "卓",
		colCourse: "コース",
		colNotes: "アレルギー・予約メモ",
		colSource: "予約経路",
		colStatus: "ステータス",
		colAction: "操作",
		openOf: "{name}の詳細を表示する",
		reminder: "来店前の確認",
		reminderConfirmed: "確認済み",
		reminderUnanswered: "回答なし",
	},
	{
		all: "All",
		active: "Upcoming & seated",
		seated: "Seated",
		done: "Left",
		gone: "Cancelled",
		search: "Name, phone, code",
		colTime: "Time",
		colName: "Name",
		colParty: "Guests",
		colTables: "Table",
		colCourse: "Course",
		colNotes: "Allergies, notes",
		colSource: "Booked via",
		colStatus: "Status",
		colAction: "Action",
		periodTotal: "{groups} groups, {covers} guests",
		apart: " (plus {parts})",
		apartWalkIn: "walk-in {total}",
		apartHold: "on hold {total}",
		apartGone: "cancelled {total}",
	},
);

/**
 * 列の幅。見出しの行と予約の行で同じものを使う。
 * 狭い幅ではコース・メモをお名前の下に置き、1000px 以上では独立した列にする（お名前と人数の間を空けない）。
 */
const COLUMNS = cx(
	"@min-[640px]:grid-cols-[56px_minmax(0,1fr)_44px_minmax(56px,120px)_88px_132px]",
	"@min-[1000px]:grid-cols-[56px_minmax(150px,1.1fr)_44px_minmax(64px,120px)_minmax(0,1.2fr)_minmax(0,1.5fr)_104px_96px_124px]",
);
/** お名前の下に出している間の表示と、独立した列の表示 */
const UNDER_NAME = "@min-[1000px]:hidden";
const OWN_COLUMN = "@max-[999px]:hidden";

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
	unanswered,
	onOpen,
	onAct,
	onReset,
}: {
	state: LedgerState;
	nowMs: number | null;
	filter: ListFilter;
	query: string;
	selectedId: string | null;
	/** 来店前の確認に、お客様の回答が無い予約 */
	unanswered?: ReadonlySet<string>;
	onOpen: (id: string) => void;
	onAct: (reservation: Reservation, action: ReservationAction) => void;
	/** 絞り込みを外す */
	onReset: () => void;
}) {
	const t = useT(listMessages);
	const locale = useLocale();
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

	if (all.length === 0)
		return (
			<EmptyState title={t("emptyDay", { date: formatDate(state.serviceDate, locale) })} body={t("emptyDayBody")} />
		);
	if (groups.length === 0) {
		return (
			<EmptyState
				title={t("nothingFound")}
				body={t("nothingFoundBody")}
				action={<Button onClick={onReset}>{t("all")}</Button>}
			/>
		);
	}
	const countOf = (rows: readonly Reservation[]) => t("periodTotal", headcountOf(rows));
	/** 予約の組数と人数。ウォークイン・仮予約・キャンセルは、行には出すが合計に含めず、括弧の中に分けて書く */
	const totalOf = (rows: readonly Reservation[]) => {
		const booked = rows.filter((row) => isBooked(row.status) && !isWalkIn(row));
		if (booked.length === 0) return countOf(rows);
		const walkIns = rows.filter((row) => isBooked(row.status) && isWalkIn(row));
		const hold = rows.filter((row) => row.status === "hold");
		const gone = rows.filter((row) => row.status === "cancelled" || row.status === "no_show");
		const parts = [
			walkIns.length > 0 && t("apartWalkIn", { total: countOf(walkIns) }),
			hold.length > 0 && t("apartHold", { total: countOf(hold) }),
			gone.length > 0 && t("apartGone", { total: countOf(gone) }),
		].filter(Boolean);
		return (
			<>
				{countOf(booked)}
				{parts.length > 0 && <span className="inline-block">{t("apart", { parts: parts.join("・") })}</span>}
			</>
		);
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
			{/* 行の操作の名前は、行の中のボタンが読み上げる */}
			<div
				aria-hidden
				className={cx(
					"sticky top-0 z-10 hidden h-10 items-center gap-x-3 border-b border-line bg-canvas px-4 text-sub font-medium whitespace-nowrap text-ink-3 @min-[640px]:grid",
					COLUMNS,
				)}>
				<span>{t("colTime")}</span>
				<span>{t("colName")}</span>
				<span>{t("colParty")}</span>
				<span>{t("colTables")}</span>
				<span className={OWN_COLUMN}>{t("colCourse")}</span>
				<span className={OWN_COLUMN}>{t("colNotes")}</span>
				<span className={OWN_COLUMN}>{t("colSource")}</span>
				<span>{t("colStatus")}</span>
				<span className="text-right">{t("colAction")}</span>
			</div>
			{groups.map((group, index) => (
				<section key={`${group.key}:${index}`} aria-label={group.title}>
					<h2 className="sticky top-0 z-10 flex min-h-9 @min-[640px]:top-10 items-center gap-3 border-b border-line bg-surface-2 px-4 py-1.5 text-note font-bold">
						<span className="shrink-0">{group.title}</span>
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
								isUnanswered={unanswered?.has(row.id) ?? false}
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
	isUnanswered,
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
	isUnanswered: boolean;
	onOpen: (id: string) => void;
	onAct: (reservation: Reservation, action: ReservationAction) => void;
}) {
	const t = useT(ledgerMessages);
	const list = useT(listMessages);
	const source = useT(sourceMessages);
	const action = useT(actionMessages);
	const name = useGuestLabel()(row);
	const isGone = status === "cancelled" || status === "no_show";
	const reminder =
		row.status !== "confirmed"
			? null
			: row.guestConfirmedMs !== null
				? "reminderConfirmed"
				: isUnanswered
					? "reminderUnanswered"
					: null;
	const notes = [...new Set([row.occasion, ...row.tags, row.staffNote])].filter(Boolean).join("・");
	const facts = [courses, notes].filter(Boolean).join("・");
	const unsentMark = unsent && (
		<span className="rounded-[3px] border border-line-strong px-1 text-sub font-bold text-ink-2">
			{t(unsent === "new" ? "unsentNew" : "unsentChanged")}
		</span>
	);
	return (
		<li
			data-row={row.id}
			className={cx(
				"relative grid min-h-14 grid-cols-[56px_minmax(0,1fr)_auto] items-center gap-x-3 border-b border-line px-4 py-1.5",
				COLUMNS,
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
					<span className={cx("contents", UNDER_NAME)}>
						<AllergyTag items={row.allergies} />
					</span>
					{unsentMark}
					{reminder && (
						<span
							className={cx(
								"rounded-[3px] border px-1 text-sub font-bold",
								reminder === "reminderUnanswered" ? "border-warn-line text-warn" : "border-line-strong text-ink-2",
							)}>
							<span className="@max-[639px]:sr-only">{list("reminder")}: </span>
							{list(reminder)}
						</span>
					)}
					{facts && <span className={cx("truncate @max-[639px]:hidden", UNDER_NAME)}>{facts}</span>}
				</p>
			</div>
			<span className="font-semibold @max-[639px]:hidden">{t("party", { n: row.partySize })}</span>
			<span className={cx("truncate font-semibold @max-[639px]:hidden", !tables && !isGone && "text-warn")}>
				{tables || (isGone ? "" : t("unassigned"))}
			</span>
			<span className={cx("truncate text-note text-ink-2", OWN_COLUMN)}>{courses}</span>
			<span className={cx("flex min-w-0 flex-wrap items-center gap-x-2 text-note text-ink-2", OWN_COLUMN)}>
				<AllergyTag items={row.allergies} />
				{notes && <span className="max-w-full truncate">{notes}</span>}
			</span>
			<span className={cx("truncate text-note text-ink-3", OWN_COLUMN)}>{row.sourceMedia ?? source(row.source)}</span>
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
