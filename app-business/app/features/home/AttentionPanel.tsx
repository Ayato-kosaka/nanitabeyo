import type { InboxEntry } from "@shared/contracts/inbox";
import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { tableIdsOf } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { toServiceTime } from "@shared/domain/serviceDate";
import { ChevronDown, Phone } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { cx } from "../../lib/cx";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDate, formatDateShort, formatMonthDay, formatTime, joinDateTime } from "../../lib/time";
import { useLedger } from "../../offline";
import {
	Badge,
	Button,
	EmptyState,
	LinkButton,
	Menu,
	Panel,
	Table,
	TextLink,
	type BadgeTone,
	type Column,
} from "../../ui";
import type { Attention } from "../inbox/attention";
import { inboxMessages, kindMessages } from "../inbox/messages";
import { entryFromLedger, KIND_TONE } from "../inbox/sections";
import { useAnswer } from "../inbox/useAnswer";
import { useEntryText } from "../inbox/useEntryText";
import { useOpenEntries } from "../inbox/useInbox";
import {
	ledgerMessages,
	sourceMessages,
	StatusTag,
	tableNames,
	useGuestLabel,
	useLedgerActions,
	useStatusText,
	visualStatusOf,
} from "../ledger";
import { attentionMessages, homeMessages } from "./messages";

const SHOWN = 8;
const MINUTE = 60_000;

/** 表の 1 行。台帳の予約と、受信した項目が持つ ほかの日の予約を、同じ形にそろえる */
type Line = {
	key: string;
	attention: Attention | null;
	booking: Booking | null;
};
type Booking = Pick<
	Reservation,
	| "id"
	| "lockNo"
	| "serviceDate"
	| "startMs"
	| "partySize"
	| "guestName"
	| "guestPhoneE164"
	| "source"
	| "sourceMedia"
	| "requestExpiresMs"
> & { status: Reservation["status"]; tables: string };

type Shared = { state: LedgerState; nowMs: number; today: string };

/** 要対応の予約。ホームでは先頭の数件、受付管理では台帳から分かるもの（未到着・未配席など）の全件を出す */
export function AttentionPanel({
	attention,
	title,
	...shared
}: Shared & { attention: readonly Attention[]; title?: string }) {
	const t = useT(homeMessages);
	const { store } = useStore();
	const entries = useOpenEntries();
	const { state } = shared;
	const lines = attention.map((one) => ({ key: one.key, attention: one, booking: bookingOf(state, one, entries) }));
	return (
		<LinesPanel
			{...shared}
			title={title ?? t("todo")}
			description={
				title
					? t("todoAll", { n: lines.length })
					: t("todoTop", { shown: Math.min(SHOWN, lines.length), n: lines.length })
			}
			to={title ? undefined : `/app/${store.id}/inbox`}
			lines={lines}
			limit={title ? lines.length : SHOWN}
			first={{ key: "kind", header: t("kind"), isCorner: true, cell: (line) => <Kind line={line} /> }}
		/>
	);
}

/** これから来店する予約。時刻順 */
export function ArrivalsPanel({
	rows,
	limit,
	lead,
	...shared
}: Shared & { rows: readonly Reservation[]; limit: number; lead?: string }) {
	const t = useT(homeMessages);
	const locale = useLocale();
	const { store } = useStore();
	const { state, nowMs, today } = shared;
	const isToday = state.serviceDate === today;
	return (
		<LinesPanel
			{...shared}
			title={
				isToday
					? t("arrivals")
					: t(state.serviceDate < today ? "bookedOn" : "arrivalsOn", { date: formatDate(state.serviceDate, locale) })
			}
			description={lead ?? t("arrivalsOrder")}
			to={`/app/${store.id}/ledger/list?date=${state.serviceDate}`}
			lines={rows.map((row) => ({ key: row.id, attention: null, booking: ofRow(state, row) }))}
			limit={limit}
			last={{
				key: "status",
				header: t("status"),
				isCorner: true,
				cell: (line) => <Status line={line} state={state} nowMs={nowMs} />,
			}}
			empty={<EmptyState title={t("arrivalsNone")} body={isToday ? t("arrivalsNoneBody") : undefined} />}
		/>
	);
}

function LinesPanel({
	state,
	nowMs,
	today,
	title,
	description,
	to,
	lines,
	limit,
	first,
	last,
	empty,
}: Shared & {
	title: string;
	description: string;
	/** すべてを表示する画面。全件を出しているときは省く */
	to?: string;
	lines: readonly Line[];
	limit: number;
	/** 種別ごとに足す列 */
	first?: Column<Line>;
	last?: Column<Line>;
	empty?: ReactNode;
}) {
	const t = useT(homeMessages);
	const rows = lines.slice(0, limit);
	const columns: (Column<Line> | undefined)[] = [
		first,
		{
			key: "when",
			header: t("when"),
			cell: (line) => <When line={line} nowMs={nowMs} today={today} />,
		},
		{ key: "guest", header: t("guest"), isTitle: true, cell: (line) => <Guest line={line} state={state} /> },
		{ key: "source", header: t("source"), isHiddenOnTablet: true, cell: (line) => <Source line={line} /> },
		last,
		{
			key: "action",
			header: t("action"),
			isAction: true,
			width: "1%",
			cell: (line) => <Action line={line} state={state} today={today} />,
		},
	];
	return (
		<Panel
			title={title}
			description={description}
			className="last:flex-1"
			aside={to && <TextLink to={to}>{t("showAll")}</TextLink>}
			footer={
				rows.length > 0 && (
					<>
						<span>{t("fetched", { time: formatTime(nowMs, state.timeZone, 24) })}</span>
						<span>
							{rows.length < lines.length
								? t("range", { shown: rows.length, n: lines.length })
								: t("whole", { n: lines.length })}
						</span>
					</>
				)
			}>
			<Table
				caption={title}
				columns={columns.filter((column) => column !== undefined)}
				rows={rows}
				rowKey={(line) => line.key}
				empty={empty}
			/>
		</Panel>
	);
}

const ofRow = (state: LedgerState, row: Reservation): Booking => ({
	...row,
	tables: tableNames(state, tableIdsOf(state, row.id)),
});
function bookingOf(
	state: LedgerState,
	{ row, item }: Attention,
	entries: ReadonlyMap<string, InboxEntry>,
): Booking | null {
	if (row) return ofRow(state, row);
	const other = item && entries.get(item.id)?.reservation;
	return other ? { ...other, tables: other.tables.join("・") } : null;
}

const Two = ({ top, bottom, tone }: { top: ReactNode; bottom?: ReactNode; tone?: "alert" | "caution" }) => (
	<>
		<span className="block whitespace-nowrap">{top}</span>
		{bottom && (
			<span
				className={cx(
					"block text-sub leading-5 font-normal whitespace-nowrap",
					tone === "alert"
						? "font-medium! text-alert"
						: tone === "caution"
							? "font-medium! text-caution-ink"
							: "text-ink-3",
				)}>
				{bottom}
			</span>
		)}
	</>
);

const LEDGER_TONE: Partial<Record<Attention["kind"], BadgeTone>> = {
	late: "danger",
	occupied: "danger",
	unassigned: "warn",
	reseated: "warn",
};
function Kind({ line: { attention } }: { line: Line }) {
	const own = useT(attentionMessages);
	const received = useT(kindMessages);
	if (!attention) return null;
	const { kind } = attention;
	return (
		<Badge tone={LEDGER_TONE[kind] ?? KIND_TONE[kind as keyof typeof KIND_TONE]}>
			{kind in attentionMessages.ja
				? own(kind as keyof (typeof attentionMessages)["ja"])
				: received(kind as keyof (typeof kindMessages)["ja"])}
		</Badge>
	);
}

function Status({ line: { booking }, state, nowMs }: { line: Line; state: LedgerState; nowMs: number }) {
	const text = useStatusText();
	const row = booking && state.reservations[booking.id];
	if (!row) return null;
	return (
		<StatusTag status={visualStatusOf(row, nowMs, state.settings).status} text={text(row, nowMs, state.settings)} />
	);
}

/** 来店日時と、いつまでに対応するか */
function When({ line, nowMs, today }: { line: Line; nowMs: number; today: string }) {
	const t = useT(homeMessages);
	const locale = useLocale();
	const { store } = useStore();
	const { attention, booking } = line;
	const clock = (ms: number) => formatTime(ms, store.timeZone, store.dayEndHour);
	// 補足の行は、360px でも操作のボタンと並ぶ。曜日は来店日時にだけ書く
	const moment = (ms: number) => {
		const day = toServiceTime(new Date(ms), store.timeZone, store.dayEndHour).serviceDate;
		return day === today ? clock(ms) : joinDateTime(formatMonthDay(day, locale), clock(ms));
	};
	if (!booking) {
		const receivedMs = attention?.item?.createdMs;
		return <Two top="—" bottom={receivedMs && t("received", { time: moment(receivedMs) })} />;
	}
	const top = attention
		? joinDateTime(formatDateShort(booking.serviceDate, locale), clock(booking.startMs))
		: clock(booking.startMs);
	if (booking.serviceDate < today) return <Two top={top} bottom={attention && t("past")} />;
	const past = Math.floor((nowMs - booking.startMs) / MINUTE);
	const expires = booking.requestExpiresMs;
	if (attention?.kind === "request" && expires) {
		const left = Math.ceil((expires - nowMs) / MINUTE);
		return left <= 0 ? (
			<Two top={top} tone="alert" bottom={t("answerOver")} />
		) : left <= 60 ? (
			<Two top={top} tone="caution" bottom={t("answerLeft", { n: left })} />
		) : (
			<Two top={top} tone="caution" bottom={t("answerBy", { time: moment(expires) })} />
		);
	}
	if (attention?.kind === "occupied" && attention.seated) {
		return <Two top={top} tone="alert" bottom={t("freeBy", { end: clock(attention.seated.row.endMs) })} />;
	}
	if (booking.serviceDate === today && past > 0) {
		return (
			<Two
				top={top}
				tone="alert"
				bottom={past < 60 ? t("lateBy", { n: past }) : t("lateLong", { n: Math.floor(past / 60) })}
			/>
		);
	}
	const hours = Math.floor(-past / 60);
	return (
		<Two
			top={top}
			bottom={
				booking.serviceDate !== today
					? t("startsDays", { n: daysBetween(today, booking.serviceDate) })
					: hours < 1
						? t("startsIn", { n: -past })
						: t("startsAfter", { n: hours })
			}
		/>
	);
}
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

function Guest({ line: { attention, booking }, state }: { line: Line; state: LedgerState }) {
	const t = useT(homeMessages);
	const shared = useT(ledgerMessages);
	const guestLabel = useGuestLabel();
	const { store } = useStore();
	const textOf = useEntryText();
	const received = useT(inboxMessages);
	if (!booking) {
		// 特定の予約に結び付かない項目（連携・配席）は、対応の内容を書く
		return (
			<span className="line-clamp-2 max-w-60 text-sub leading-[18px] font-normal text-ink-2">
				{attention?.count
					? t("reseatedCount", { n: attention.count })
					: attention?.item
						? (textOf(entryFromLedger(state, attention.item)) ?? received("otherDay"))
						: "—"}
			</span>
		);
	}
	return (
		<Two
			top={
				<Link
					to={`/app/${store.id}/reservations/${booking.id}?date=${booking.serviceDate}`}
					className="relative font-medium text-ink after:absolute after:-inset-x-2 after:-inset-y-3 pointer-coarse:after:-inset-y-3.5 hover-fine:text-link hover-fine:underline hover-fine:underline-offset-4">
					{guestLabel(booking)}
				</Link>
			}
			bottom={
				<>
					{[t("people", { n: booking.partySize }), booking.tables || shared("unassigned")].join("・")}
					{/* 予約経路の列を出さない幅では、ここに書く */}
					<span className="max-md:hidden xl:hidden">
						・<Source line={{ booking }} />
					</span>
				</>
			}
		/>
	);
}

function Source({ line: { booking } }: { line: Pick<Line, "booking"> }) {
	const source = useT(sourceMessages);
	return <span className="whitespace-nowrap">{booking ? (booking.sourceMedia ?? source(booking.source)) : "—"}</span>;
}

/** 種別ごとに、次に行う操作を 1 つだけ出す */
function Action({ line, state, today }: { line: Line; state: LedgerState; today: string }) {
	const t = useT(homeMessages);
	const { store, can } = useStore();
	const guestLabel = useGuestLabel();
	const ledger = useLedger();
	const { attention, booking } = line;
	const { run } = useLedgerActions(state.serviceDate);
	const { answer, isAnswering } = useAnswer(booking?.serviceDate ?? today);
	const root = `/app/${store.id}`;
	const kind = attention?.kind;
	const canWrite = can("reservation:write");
	const canSeat = can("seating:write");
	const reservation = booking && `${root}/reservations/${booking.id}?date=${booking.serviceDate}`;
	const inLedger = booking && `${root}/ledger?date=${booking.serviceDate}&r=${booking.id}`;

	if (kind === "request" && booking && canWrite) {
		return (
			<Menu
				label={t("answering")}
				align="end"
				trigger={
					<Button size="s" isBusy={isAnswering} className={ROW_BUTTON}>
						{t("answer")}
						<ChevronDown aria-hidden className="-mr-0.5 size-3.5 text-ink-3" />
					</Button>
				}
				groups={[
					{
						items: [
							{ key: "accept", label: t("accept"), onSelect: () => void answer(booking, "confirm") },
							{ key: "decline", label: t("decline"), onSelect: () => void answer(booking, "decline") },
						],
					},
				]}
			/>
		);
	}
	if (booking && (kind === "late" || !kind)) {
		const seat: LedgerCommand = { type: "reservation.action", id: booking.id, action: "seat" };
		const canSeatNow = canWrite && booking.serviceDate === today && ledger.preview(seat, state.serviceDate).ok;
		const phone = kind === "late" && can("guest:read_contact") ? booking.guestPhoneE164 : null;
		return (
			<span className="flex items-center justify-end gap-1.5">
				{phone && <Call phone={phone} name={guestLabel(booking)} />}
				{canSeatNow ? (
					<Button
						size="s"
						className={ROW_BUTTON}
						onClick={() => void run(seat, { done: t("seated", { name: guestLabel(booking) }) })}>
						{t("seat")}
					</Button>
				) : (
					<RowLink to={reservation!}>{t("check")}</RowLink>
				)}
			</span>
		);
	}
	if (inLedger && canSeat && kind === "unassigned") return <RowLink to={inLedger}>{t("pickTable")}</RowLink>;
	if (inLedger && canSeat && (kind === "occupied" || kind === "overlap")) {
		return <RowLink to={inLedger}>{t("changeTable")}</RowLink>;
	}
	if (kind === "reseated" || kind === "freeze_confirm") {
		const date = String(attention?.item?.payload.serviceDate ?? state.serviceDate);
		return <RowLink to={`${root}/seating?date=${date}`}>{t("checkSeating")}</RowLink>;
	}
	return <RowLink to={attention?.item ? `${root}/inbox` : (reservation ?? `${root}/inbox`)}>{t("check")}</RowLink>;
}

/** 表の行に置くボタン。見た目は 30px、押せる範囲は上下に広げて 44px にする */
const ROW_BUTTON = "relative after:absolute after:-inset-x-0.5 after:-inset-y-[7px]";
const RowLink = ({ to, children }: { to: string; children: string }) => (
	<LinkButton to={to} size="s" className={ROW_BUTTON}>
		{children}
	</LinkButton>
);

function Call({ phone, name }: { phone: string; name: string }) {
	const t = useT(homeMessages);
	return (
		<a
			href={`tel:${phone}`}
			aria-label={t("call", { name })}
			className={cx(
				ROW_BUTTON,
				"inline-flex min-h-control-s w-control-s items-center justify-center rounded-m border border-line-btn bg-surface hover-fine:border-line-input hover-fine:bg-quiet",
			)}>
			<Phone aria-hidden className="size-4 text-ink-2" />
		</a>
	);
}
