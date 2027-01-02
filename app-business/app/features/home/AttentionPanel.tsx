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
import { formatDate, formatDateShort, formatMoment, formatMonthDay, formatTime, joinDateTime } from "../../lib/time";
import { useLedger } from "../../offline";
import { Button, EmptyState, LinkButton, List, ListRow, Menu, Panel, Table, TextLink, type Column } from "../../ui";
import type { Attention } from "../inbox/attention";
import { Kinds } from "../inbox/Kinds";
import { inboxMessages } from "../inbox/messages";
import { entryFromLedger, isCallItem, isCallKind, isInHouse, kindOf } from "../inbox/sections";
import { registerPath } from "../inbox/registerPath";
import { useAnswer } from "../inbox/useAnswer";
import { useEntryText } from "../inbox/useEntryText";
import {
	ledgerMessages,
	sourceMessages,
	StatusTag,
	tableNames,
	AllergyTag,
	useGuestLabel,
	useLedgerActions,
	useStatusText,
	visualStatusOf,
} from "../ledger";
import { homeMessages } from "./messages";
import type { TableOf } from "./useTableOf";

/** 10 件までは全件を出す。残りだけのために画面を移らせない */
const SHOWN = 10;
const MINUTE = 60_000;

/** 表の 1 行。台帳の予約と、受信した項目が持つ ほかの日の予約を、同じ形にそろえる */
type Line = {
	key: string;
	attention: Attention | null;
	booking: Booking | null;
	/** 受信した項目の中身（相手の予約を含む） */
	entries: readonly InboxEntry[];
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
	| "allergies"
> & { status: Reservation["status"]; tables: string };

type Shared = { state: LedgerState; nowMs: number; today: string };

/** 要対応の予約。ホームでは先頭の 10 件、受付管理では台帳から分かるもの（未到着・未配席など）の全件を出す */
export function AttentionPanel({
	attention,
	entries,
	title,
	...shared
}: Shared & {
	attention: readonly Attention[];
	/** 受信した項目の中身。ほかの日の予約の日時とお名前を表示するために使う */
	entries: ReadonlyMap<string, InboxEntry>;
	title?: string;
}) {
	const t = useT(homeMessages);
	const { store } = useStore();
	const { state, today } = shared;
	const lines = attention.map((one): Line => {
		const own = one.items.map((item) => entries.get(item.id) ?? entryFromLedger(state, item));
		return { key: one.key, attention: one, booking: bookingOf(state, one, own), entries: own };
	});
	const limit = title ? lines.length : SHOWN;
	const partOf = ({ isOverdue, isDueToday }: Attention) =>
		isOverdue ? "groupOverdue" : isDueToday ? "groupToday" : "groupLater";
	return (
		<LinesPanel
			{...shared}
			title={title ?? t("todo")}
			description={
				title
					? t("todoCount", { n: lines.length })
					: lines.length > limit
						? t("todoTop", { shown: limit, n: lines.length })
						: t("todoAll", { n: lines.length })
			}
			to={title ? undefined : `/app/${store.id}/inbox`}
			lines={lines}
			limit={limit}
			groupOf={
				state.serviceDate === today
					? ({ attention: one }) =>
							t(partOf(one!), { n: attention.filter((other) => partOf(other) === partOf(one!)).length })
					: undefined
			}
			first={{
				key: "kind",
				header: t("kind"),
				isLead: true,
				width: "124px",
				cell: (line) => line.attention && <Kinds attention={line.attention} />,
			}}
		/>
	);
}

/** これから来店する予約。時刻順 */
export function ArrivalsPanel({
	rows,
	limit,
	lead,
	tableOf,
	...shared
}: Shared & { rows: readonly Reservation[]; limit: number; lead?: string; tableOf: TableOf }) {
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
					: t(state.serviceDate < today ? "visits" : "arrivalsOn", {
							date: formatDate(state.serviceDate, locale, today),
						})
			}
			description={lead ?? t("arrivalsOrder")}
			to={`/app/${store.id}/ledger/list?date=${state.serviceDate}`}
			lines={rows.map((row) => ({
				key: row.id,
				attention: null,
				booking: { ...row, tables: tableOf(row) },
				entries: [],
			}))}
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

/** 要対応の件数が多い日に、副の列へ置く «次の来店»。来店の近い順に数組だけ出し、残りは台帳で見る */
export function NextArrivals({
	state,
	rows,
	tableOf,
}: {
	state: LedgerState;
	rows: readonly Reservation[];
	tableOf: TableOf;
}) {
	const t = useT(homeMessages);
	const guestLabel = useGuestLabel();
	const { store } = useStore();
	return (
		<Panel title={t("next")} aside={<TextLink to={`/app/${store.id}/ledger/list`}>{t("showAll")}</TextLink>}>
			<List label={t("next")}>
				{rows.map((row) => (
					<ListRow
						key={row.id}
						to={`/app/${store.id}/reservations/${row.id}?date=${state.serviceDate}`}
						leading={
							<span className="w-11 shrink-0 text-data font-bold tabular-nums">
								{formatTime(row.startMs, state.timeZone, state.settings.dayEndHour)}
							</span>
						}
						title={
							<span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-data">
								<span>
									{guestLabel(row)}{" "}
									<span className="font-normal whitespace-nowrap text-ink-3">{t("people", { n: row.partySize })}</span>
								</span>
								<AllergyTag items={row.allergies} />
							</span>
						}
						trailing={<span className="shrink-0 text-data text-ink-2">{tableOf(row)}</span>}
					/>
				))}
			</List>
		</Panel>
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
	groupOf,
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
	/** 行の前に置く小見出し。値が変わる所で 1 回だけ出す */
	groupOf?: (line: Line) => string;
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
			cell: (line) => <When line={line} state={state} nowMs={nowMs} today={today} />,
		},
		{
			key: "guest",
			header: t(first ? "guestReason" : "guest"),
			isTitle: true,
			cell: (line) => <Guest line={line} state={state} nowMs={nowMs} today={today} />,
		},
		{
			key: "source",
			header: t("source"),
			isHiddenOnTablet: true,
			isHiddenOnPhone: true,
			cell: (line) => <Source line={line} />,
		},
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
			footer={rows.length < lines.length && t("range", { shown: rows.length, n: lines.length })}>
			<Table
				caption={title}
				columns={columns.filter((column) => column !== undefined)}
				rows={rows}
				rowKey={(line) => line.key}
				groupOf={groupOf}
				empty={empty}
			/>
		</Panel>
	);
}

const ofRow = (state: LedgerState, row: Reservation): Booking => ({
	...row,
	tables: tableNames(state, tableIdsOf(state, row.id)),
});
function bookingOf(state: LedgerState, { row }: Attention, entries: readonly InboxEntry[]): Booking | null {
	if (row) return ofRow(state, row);
	const other = entries.find((entry) => entry.reservation)?.reservation;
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

function Status({ line: { booking }, state, nowMs }: { line: Line; state: LedgerState; nowMs: number }) {
	const text = useStatusText();
	const row = booking && state.reservations[booking.id];
	if (!row) return null;
	return (
		<StatusTag status={visualStatusOf(row, nowMs, state.settings).status} text={text(row, nowMs, state.settings)} />
	);
}

/** 来店日時と、いつまでに対応するか */
function When({ line, state, nowMs, today }: { line: Line } & Shared) {
	const t = useT(homeMessages);
	const locale = useLocale();
	const { store } = useStore();
	const { attention, booking } = line;
	const clock = (ms: number) => formatTime(ms, store.timeZone, store.dayEndHour);
	const dayOf = (ms: number) => toServiceTime(new Date(ms), store.timeZone, store.dayEndHour).serviceDate;
	// 補足の行は、360px でも操作のボタンと並ぶ。曜日は来店日時にだけ書く
	const moment = (ms: number) =>
		dayOf(ms) === today ? clock(ms) : joinDateTime(formatMonthDay(dayOf(ms), locale), clock(ms));
	const [entry] = line.entries;
	const startMs = booking?.startMs ?? numberOf(entry?.payload.startMs);
	if (startMs === null) {
		const received = entry && t("received", { time: moment(entry.createdMs) });
		if (attention?.kinds[0] === "unregistered") return <Two top={t("whenUnknown")} bottom={received} />;
		const date = entry?.payload.serviceDate ?? (attention?.kinds[0] === "reseated" && today);
		return <Two top={typeof date === "string" ? formatDateShort(date, locale) : "—"} bottom={received} />;
	}
	const day = dayOf(startMs);
	const top = attention ? joinDateTime(formatDateShort(day, locale), clock(startMs)) : clock(startMs);
	const tone = attention?.isDueToday ? "alert" : "caution";
	const span = (ms: number) => {
		const minutes = Math.floor(ms / MINUTE);
		const [h, n] = [Math.floor(minutes / 60), minutes % 60];
		return t(minutes < 1 ? "spanUnder" : h === 0 ? "spanMinutes" : n === 0 ? "spanHours" : "spanLong", { h, n });
	};
	const row = booking && state.reservations[booking.id];
	if (attention?.isWaiting && row?.arrivedMs) {
		return <Two top={top} tone="alert" bottom={t("waitingFor", { time: span(nowMs - row.arrivedMs) })} />;
	}
	if (attention && row?.seatedMs && isInHouse(row)) {
		return <Two top={top} bottom={t("inUseFor", { time: span(nowMs - row.seatedMs) })} />;
	}
	const expires = booking?.requestExpiresMs;
	if (attention?.kinds[0] === "request" && expires) {
		const left = Math.ceil((expires - nowMs) / MINUTE);
		return (
			<Two
				top={top}
				tone={tone}
				bottom={
					left <= 0
						? t("answerOver")
						: left <= 60
							? t("answerLeft", { n: left })
							: t("answerBy", { time: moment(expires) })
				}
			/>
		);
	}
	if (attention?.dueMs && attention.dueMs !== startMs) {
		return <Two top={top} tone={tone} bottom={t("dueBy", { time: formatDateShort(dayOf(attention.dueMs), locale) })} />;
	}
	if (day < today) return <Two top={top} bottom={attention && t("past")} />;
	const past = nowMs - startMs;
	if (day === today && past >= MINUTE) {
		const isLate = attention?.kinds.some((kind) => kind === "late" || kind === "unattended");
		return <Two top={top} tone="alert" bottom={t(isLate ? "lateBy" : "overBy", { time: span(past) })} />;
	}
	const days = daysBetween(today, day);
	return (
		<Two
			top={top}
			bottom={
				days > 1
					? t("startsDays", { n: days })
					: days === 1
						? t("tomorrow")
						: t("startsIn", { time: span(Math.max(0, -past)) })
			}
		/>
	);
}
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const numberOf = (value: unknown) => (typeof value === "number" ? value : null);

function Guest({ line, state, nowMs, today }: { line: Line } & Shared) {
	const t = useT(homeMessages);
	const shared = useT(ledgerMessages);
	const guestLabel = useGuestLabel();
	const { store } = useStore();
	const { attention, booking, entries } = line;
	const reasons = useReasons(line, { state, nowMs, today });
	const source = useSource(line);
	const party = booking?.partySize ?? numberOf(entries[0]?.payload.partySize);
	const row = booking && state.reservations[booking.id];
	const about = [
		party && t("people", { n: party }),
		booking && (booking.tables || (attention?.kinds.includes("unassigned") ? null : shared("unassigned"))),
		attention && row?.status === "confirmed" && row.arrivedMs !== null && t("arrivedMark"),
	].filter(Boolean);
	return (
		<>
			{(booking || party) && (
				<span className="flex flex-wrap items-baseline gap-x-2">
					{booking ? (
						<Link
							to={`/app/${store.id}/reservations/${booking.id}?date=${booking.serviceDate}`}
							className="relative font-medium [overflow-wrap:anywhere] text-ink after:absolute after:-inset-x-2 after:-inset-y-3 pointer-coarse:after:-inset-y-3.5 hover-fine:text-link hover-fine:underline hover-fine:underline-offset-4">
							{guestLabel(booking)}
						</Link>
					) : (
						<span className="font-medium">{t("nameUnknown")}</span>
					)}
					<span className="text-sub leading-5 font-normal whitespace-nowrap text-ink-3">
						{about.join("・")}
						{/* 予約経路の列を出さない幅では、ここに書く */}
						{source && (
							<span className="xl:hidden">
								{about.length > 0 && "・"}
								{source}
							</span>
						)}
					</span>
					{booking && <AllergyTag items={booking.allergies} />}
				</span>
			)}
			{reasons.map((reason) => (
				<span key={reason} className="block max-w-[46ch] text-sub leading-[18px] font-normal text-ink-2">
					{reason}
				</span>
			))}
		</>
	);
}

/** なぜ対応が必要か。種別ごとに 1 文 */
function useReasons({ attention, entries, booking }: Line, { state, nowMs, today }: Shared): string[] {
	const t = useT(homeMessages);
	const inbox = useT(inboxMessages);
	const textOf = useEntryText();
	const guestLabel = useGuestLabel();
	const locale = useLocale();
	const { store } = useStore();
	if (!attention) return [];
	const expires = booking?.requestExpiresMs;
	return attention.kinds.flatMap((kind): string | string[] => {
		const received = entries.filter((entry) => kindOf(entry) === kind);
		if (kind === "request") {
			if (!expires) return [];
			return expires <= nowMs
				? inbox("replyOver")
				: inbox("replyBy", { time: formatMoment(expires, today, store, locale) });
		}
		if (received.length > 0) return received.flatMap((entry) => textOf(entry, attention.count) ?? []);
		if (kind === "occupied" && attention.seated) {
			const { row, tableId } = attention.seated;
			return t("occupiedBy", {
				table: state.tables[tableId]?.name ?? "",
				time: formatTime(row.startMs, store.timeZone, store.dayEndHour),
				name: guestLabel(row),
				end: formatTime(row.endMs, store.timeZone, store.dayEndHour),
				guest: booking ? guestLabel(booking) : "",
			});
		}
		if (kind === "late") return t("lateReason");
		if (kind === "unassigned") return t("unassignedReason");
		if (kind === "reseated") return t("reseatedCount", { n: attention.count ?? 0 });
		return [];
	});
}

/** 予約経路。連携先の名称を受信していない項目では null */
function useSource({ booking, entries }: Pick<Line, "booking" | "entries">): string | null {
	const source = useT(sourceMessages);
	const media = entries[0]?.payload.media;
	return booking ? (booking.sourceMedia ?? source(booking.source)) : typeof media === "string" ? media : null;
}
const Source = ({ line }: { line: Pick<Line, "booking" | "entries"> }) => (
	<span className="whitespace-nowrap">{useSource(line) ?? "—"}</span>
);

/** 種別ごとに、次に行う操作を 1 つだけ出す。ボタンの幅は、どの行も同じにする */
function Action({ line, state, today }: { line: Line; state: LedgerState; today: string }) {
	const t = useT(homeMessages);
	const { store, can } = useStore();
	const guestLabel = useGuestLabel();
	const ledger = useLedger();
	const { attention, booking, entries } = line;
	const { run } = useLedgerActions(state.serviceDate);
	const { answer, isAnswering } = useAnswer(booking?.serviceDate ?? today);
	const root = `/app/${store.id}`;
	const kind = attention?.kinds[0];
	const [entry] = entries;
	const canWrite = can("reservation:write");
	const canSeat = can("seating:write");
	const reservation = booking && `${root}/reservations/${booking.id}?date=${booking.serviceDate}`;
	const inLedger = booking && `${root}/ledger?date=${booking.serviceDate}&r=${booking.id}`;
	const phone = can("guest:read_contact") ? booking?.guestPhoneE164 : null;

	if (kind === "request" && booking && canWrite) {
		return (
			<Menu
				label={t("answering")}
				align="end"
				trigger={
					<Button size="s" isBusy={isAnswering} className={cx(ROW_BUTTON, FULL, "px-1.5!")}>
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
		const isToday = canWrite && booking.serviceDate === today;
		// 来店予定の表では、いま着席できる予約にだけ操作を出す。未到着の行は、できない理由を押したときに表示する
		if (!isToday || (!kind && !ledger.preview(seat, state.serviceDate).ok)) {
			return <RowLink to={reservation!}>{t("open")}</RowLink>;
		}
		const press = () => void run(seat, { done: t("seated", { name: guestLabel(booking) }) });
		return (
			<span className={cx("flex gap-1.5", FULL)}>
				{kind && phone && <Call phone={phone} name={guestLabel(booking)} />}
				<Button size="s" className={cx(ROW_BUTTON, "flex-1 px-1.5!")} onClick={press}>
					{t("seat")}
				</Button>
			</span>
		);
	}
	if (inLedger && canSeat && kind === "unassigned") return <RowLink to={inLedger}>{t("pickTable")}</RowLink>;
	if (kind === "overlap" && attention?.seated && canWrite) {
		// どちらの組も着席中。先に来店した組の面を開き、退店を登録する
		const { row } = attention.seated;
		return (
			<RowLink
				to={`${root}/ledger?date=${row.serviceDate}&r=${row.id}`}
				label={t("leaveOf", { name: guestLabel(row) })}>
				{t("leave")}
			</RowLink>
		);
	}
	if (inLedger && canSeat && (kind === "occupied" || kind === "overlap" || kind === "blocked")) {
		// 電話での連絡が必要な予約には、電話の操作も並べる
		const calls = entries.some(isCallItem) && phone;
		return (
			<span className="flex w-max min-w-[112px] gap-1.5">
				{calls && <Call phone={phone} name={guestLabel(booking)} />}
				<RowLink to={inLedger} label={t("changeTableOf", { name: guestLabel(booking) })} className="flex-1">
					{t("changeTable")}
				</RowLink>
			</span>
		);
	}
	if (isCallKind(kind) && entries.some(isCallItem) && phone) {
		return (
			<a
				href={`tel:${phone}`}
				aria-label={t("call", { name: guestLabel(booking!) })}
				className={cx(CALL, FULL, "px-1.5")}>
				<Phone aria-hidden className="size-3.5 text-ink-2" />
				{t("callShort")}
			</a>
		);
	}
	if (kind === "unregistered" && canWrite)
		return <RowLink to={registerPath(store.id, entry, store)}>{t("register")}</RowLink>;
	if (kind === "duplicate" && entry) {
		return <RowLink to={`${root}/inbox?item=${entry.id}`}>{t("checkDuplicate")}</RowLink>;
	}
	if (kind === "payment" && reservation) return <RowLink to={reservation}>{t("checkFee")}</RowLink>;
	if (kind === "reseated" || kind === "freeze_confirm") {
		return (
			<RowLink to={`${root}/seating?date=${String(entry?.payload.serviceDate ?? state.serviceDate)}`}>
				{t("checkSeating")}
			</RowLink>
		);
	}
	return (
		<RowLink to={entry ? `${root}/inbox?item=${entry.id}` : (reservation ?? `${root}/inbox`)}>{t("check")}</RowLink>
	);
}

/** 表の行に置くボタン。見た目は 30px、押せる範囲は上下に広げて 44px にする */
const ROW_BUTTON = "relative after:absolute after:-inset-x-0.5 after:-inset-y-[7px]";
const CALL = cx(
	ROW_BUTTON,
	"inline-flex min-h-control-s items-center justify-center gap-1.5 rounded-m border border-line-btn bg-surface text-sub font-semibold text-ink hover-fine:border-line-input hover-fine:bg-quiet",
);
/** 操作の列の幅。最も長い «台帳に登録する» が入る */
const FULL = "w-[112px]";
const RowLink = ({
	to,
	label,
	className = FULL,
	children,
}: {
	to: string;
	/** 対象のお客様を含む、操作の名称（読み上げに使う） */
	label?: string;
	className?: string;
	children: string;
}) => (
	<LinkButton to={to} aria-label={label} size="s" className={cx(ROW_BUTTON, className, "px-1.5!")}>
		{children}
	</LinkButton>
);

function Call({ phone, name }: { phone: string; name: string }) {
	const t = useT(homeMessages);
	return (
		<a href={`tel:${phone}`} aria-label={t("call", { name })} className={cx(CALL, "w-control-s shrink-0")}>
			<Phone aria-hidden className="size-4 text-ink-2" />
		</a>
	);
}
