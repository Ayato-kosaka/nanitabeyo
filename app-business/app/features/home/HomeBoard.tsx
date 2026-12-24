import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { tableIdsOf } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { toServiceTime } from "@shared/domain/serviceDate";
import { Phone } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { Link } from "react-router";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatTime } from "../../lib/time";
import { useLedger } from "../../offline";
import { Badge, Button, EmptyState, LinkButton, Section } from "../../ui";
import {
	ledgerMessages,
	StatusTag,
	tableNames,
	useGuestLabel,
	useLedgerActions,
	useStatusText,
	visualStatusOf,
} from "../ledger";
import { NotesSection } from "../ledger/notes/NotesStrip";
import { homeMessages } from "./messages";
import { careOf, coursesOf, isLargeParty, loadsOf, todosOf, upcomingOf, type Todo } from "./today";

const UPCOMING = 6;
const CARE = 8;
/** 同じ種類が並びすぎると、ほかの «要る事» が画面の外へ出る */
const SAME_KIND = 3;

/** 開店前と営業中に 1 枚で見る画面。上から «手を打つ事 → これから来る組 → 気をつけるお客様 → 入り» */
export function HomeBoard({ state, nowMs, isToday }: { state: LedgerState; nowMs: number; isToday: boolean }) {
	const t = useT(homeMessages);
	const { store, can } = useStore();
	const minute = Math.floor(nowMs / 60_000) * 60_000;
	const todos = useMemo(() => todosOf(state, minute, { seat: can("seating:write") }), [state, minute, can]);
	const upcoming = useMemo(() => {
		// 上で «まだ来ていません» と出した組を、もう 1 度並べない
		const late = new Set(todos.flatMap((todo) => (todo.kind === "late" ? [todo.row.id] : [])));
		return upcomingOf(state).filter((row) => !late.has(row.id));
	}, [state, todos]);
	const isEmpty = upcoming.length === 0 && loadsOf(state, () => 0).length === 0;
	const hasTables = todos[0]?.kind !== "tables";
	return (
		<div className="grid grid-cols-1 gap-x-10 lg:grid-cols-[minmax(0,1.35fr)_minmax(320px,1fr)]">
			<div>
				<TodoSection state={state} todos={todos} isToday={isToday} next={upcoming[0] ?? null} />
				<NotesSection state={state} />
				{isEmpty && hasTables ? (
					<EmptyState
						title={t("none")}
						body={t("noneBody")}
						action={
							can("reservation:write") && (
								<LinkButton to={`/app/${store.id}/reservations/new?date=${state.serviceDate}`}>{t("add")}</LinkButton>
							)
						}
					/>
				) : (
					hasTables && (
						<Section
							title={t("upcoming")}
							aside={
								<LinkButton variant="quiet" to={`/app/${store.id}/ledger/list?date=${state.serviceDate}`}>
									{t("all")}
								</LinkButton>
							}>
							{upcoming.length === 0 ? (
								<p className="text-ink-3">{t("upcomingNone")}</p>
							) : (
								<ul aria-label={t("upcoming")} className="divide-y divide-line border-y border-line">
									{upcoming.slice(0, UPCOMING).map((row) => (
										<ReservationLine key={row.id} state={state} row={row} nowMs={minute} />
									))}
								</ul>
							)}
						</Section>
					)
				)}
			</div>
			{!isEmpty && (
				<div>
					<CareSection state={state} />
					<LoadSection state={state} isToday={isToday} />
				</div>
			)}
		</div>
	);
}

const useLineText = (state: LedgerState) => {
	const shared = useT(ledgerMessages);
	return {
		time: (ms: number) => formatTime(ms, state.timeZone, state.settings.dayEndHour),
		party: (row: Reservation) => shared("party", { n: row.partySize }),
		table: (row: Reservation) => tableNames(state, tableIdsOf(state, row.id)) || shared("unassigned"),
	};
};

function TodoSection({
	state,
	todos,
	isToday,
	next,
}: {
	state: LedgerState;
	todos: readonly Todo[];
	isToday: boolean;
	next: Reservation | null;
}) {
	const t = useT(homeMessages);
	const guestLabel = useGuestLabel();
	const text = useLineText(state);
	const seen = new Map<Todo["kind"], number>();
	const shown = todos.filter((todo) => {
		const count = (seen.get(todo.kind) ?? 0) + 1;
		seen.set(todo.kind, count);
		return count <= SAME_KIND;
	});
	const { store } = useStore();
	const hidden = todos.length - shown.length;
	return (
		<Section title={t(isToday ? "todo" : "todoOther")}>
			{todos.length === 0 ? (
				<p data-testid="todo-none" className="text-ink-2">
					{t("todoNone")}
					{isToday && next && (
						<span className="block text-note text-ink-3">
							{t("todoNoneNext", { time: text.time(next.startMs), name: guestLabel(next), party: text.party(next) })}
						</span>
					)}
				</p>
			) : (
				<ul
					aria-label={t("todo")}
					data-testid="todos"
					className="divide-y divide-line rounded-m border border-line-strong bg-surface">
					{shown.map((todo) => (
						<TodoRow key={keyOf(todo)} state={state} todo={todo} />
					))}
				</ul>
			)}
			{hidden > 0 && (
				<LinkButton
					variant="quiet"
					className="self-start"
					to={`/app/${store.id}/ledger/list?date=${state.serviceDate}`}>
					{t("moreLate", { n: hidden })}
				</LinkButton>
			)}
		</Section>
	);
}

const keyOf = (todo: Todo) =>
	"next" in todo ? `${todo.kind}-${todo.next.id}` : "row" in todo ? `${todo.kind}-${todo.row.id}` : todo.kind;

function TodoRow({ state, todo }: { state: LedgerState; todo: Todo }) {
	const t = useT(homeMessages);
	const { store, can } = useStore();
	const guestLabel = useGuestLabel();
	const text = useLineText(state);
	const ledger = useLedger();
	const { run } = useLedgerActions(state.serviceDate);
	const root = `/app/${store.id}`;
	const day = `?date=${state.serviceDate}`;
	const canWrite = can("reservation:write");
	switch (todo.kind) {
		case "tables":
			return (
				<Line title={t("tables")} note={t("tablesBody")}>
					{can("floor:write") && <LinkButton to={`${root}/settings/floor`}>{t("tablesAdd")}</LinkButton>}
				</Line>
			);
		case "request": {
			const { row } = todo;
			const name = guestLabel(row);
			return (
				<Line
					to={`${root}/reservations/${row.id}${day}`}
					title={t("request", { name, party: text.party(row) })}
					note={[
						t("requestNone", { when: text.time(row.startMs) }),
						todo.leftMinutes !== null && t("requestLeft", { n: todo.leftMinutes }),
					]}>
					{canWrite && (
						<Button
							onClick={() =>
								void run(
									{ type: "reservation.action", id: row.id, action: "confirm" },
									{ done: t("accepted", { name }) },
								)
							}>
							{t("accept")}
						</Button>
					)}
				</Line>
			);
		}
		case "late": {
			const { row } = todo;
			const name = guestLabel(row);
			const seat: LedgerCommand = { type: "reservation.action", id: row.id, action: "seat" };
			const canSeat = canWrite && ledger.preview(seat, state.serviceDate).ok;
			return (
				<Line
					to={`${root}/reservations/${row.id}${day}`}
					title={t("late", { name, party: text.party(row) })}
					note={t(todo.minutes < 60 ? "lateNote" : "lateLongNote", {
						time: text.time(row.startMs),
						n: todo.minutes < 60 ? todo.minutes : Math.floor(todo.minutes / 60),
						table: text.table(row),
					})}>
					{row.guestPhoneE164 && can("guest:read_contact") && (
						<a
							href={`tel:${row.guestPhoneE164}`}
							aria-label={t("call", { name })}
							className="flex size-11 shrink-0 items-center justify-center rounded-m border border-line-input bg-surface hover-fine:bg-surface-2">
							<Phone aria-hidden className="size-5" />
						</a>
					)}
					{canSeat && <Button onClick={() => void run(seat, { done: t("seated", { name }) })}>{t("seat")}</Button>}
				</Line>
			);
		}
		case "occupied":
			return (
				<Line
					title={t("occupied", { table: state.tables[todo.tableId]!.name })}
					note={t("occupiedNote", {
						time: text.time(todo.next.startMs),
						next: `${guestLabel(todo.next)} ${text.party(todo.next)}`,
						name: guestLabel(todo.row),
						end: text.time(todo.row.endMs),
					})}>
					<LinkButton to={`${root}/ledger${day}&r=${todo.next.id}`}>{t("occupiedOpen")}</LinkButton>
				</Line>
			);
		case "seating": {
			const parts = [
				todo.loose > 0 && t("seatingLoose", { n: todo.loose }),
				todo.changed > 0 && t("seatingChanged", { n: todo.changed }),
			].filter((part) => part !== false);
			return (
				<Line title={t(parts.length > 0 ? "seating" : "seatingWaiting")} note={parts.join("・") || t("seatingNote")}>
					<LinkButton to={`${root}/seating${day}`}>{t("seatingOpen")}</LinkButton>
				</Line>
			);
		}
		case "inbox":
			return (
				<Line title={t("inbox", { n: todo.count })} note={t("inboxNote")}>
					<LinkButton to={`${root}/inbox`}>{t("inboxOpen")}</LinkButton>
				</Line>
			);
	}
}

function Line({
	title,
	note,
	to,
	children,
}: {
	title: string;
	note: string | readonly (string | false)[];
	to?: string;
	children: ReactNode;
}) {
	const body = (
		<>
			<span className="block font-bold">{title}</span>
			<span className="block text-note text-ink-2">
				{typeof note === "string" ? note : note.filter(Boolean).join("・")}
			</span>
		</>
	);
	return (
		<li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2">
			{to ? (
				<Link to={to} className="min-h-tap min-w-[min(100%,15rem)] flex-1 py-1 hover-fine:underline">
					{body}
				</Link>
			) : (
				<div className="min-w-[min(100%,15rem)] flex-1 py-1">{body}</div>
			)}
			<div className="ml-auto flex gap-2">{children}</div>
		</li>
	);
}

function ReservationLine({
	state,
	row,
	nowMs,
	children,
}: {
	state: LedgerState;
	row: Reservation;
	nowMs?: number;
	children?: ReactNode;
}) {
	const { store } = useStore();
	const guestLabel = useGuestLabel();
	const statusText = useStatusText();
	const text = useLineText(state);
	const visual = nowMs === undefined ? null : visualStatusOf(row, nowMs, state.settings).status;
	return (
		<li>
			<Link
				to={`/app/${store.id}/reservations/${row.id}?date=${state.serviceDate}`}
				className={cx(
					"flex min-h-14 gap-3 px-2 py-2.5 hover-fine:bg-surface-2",
					children ? "items-start" : "items-center",
				)}>
				<span className="w-[52px] shrink-0 font-bold">{text.time(row.startMs)}</span>
				<span className="min-w-0 flex-1">
					<span className="flex items-baseline gap-2">
						<span className="truncate font-semibold">{guestLabel(row)}</span>
						<span className="shrink-0 whitespace-nowrap">{text.party(row)}</span>
					</span>
					{children}
				</span>
				<span className="shrink-0 font-semibold">{text.table(row)}</span>
				{visual && visual !== "confirmed" && nowMs !== undefined && (
					<StatusTag status={visual} text={statusText(row, nowMs, state.settings)} />
				)}
			</Link>
		</li>
	);
}

function CareSection({ state }: { state: LedgerState }) {
	const t = useT(homeMessages);
	const shared = useT(ledgerMessages);
	const { store } = useStore();
	const rows = useMemo(() => careOf(state), [state]);
	return (
		<Section title={t("care")}>
			{rows.length === 0 ? (
				<p className="text-ink-3">{t("careNone")}</p>
			) : (
				<ul aria-label={t("care")} data-testid="care" className="divide-y divide-line border-y border-line">
					{rows.slice(0, CARE).map((row) => (
						<ReservationLine key={row.id} state={state} row={row}>
							<span className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5 text-note">
								{row.allergies.length > 0 && (
									<span className="rounded-s border border-allergy bg-allergy-bg px-1.5 py-0.5 text-sub font-bold text-allergy">
										{shared("allergyLabel", { items: row.allergies.join("・") })}
									</span>
								)}
								{row.occasion && <Badge>{row.occasion}</Badge>}
								{row.isPrivateHire ? (
									<Badge>{t("privateHire")}</Badge>
								) : (
									isLargeParty(row) && <Badge>{t("large")}</Badge>
								)}
								{row.staffNote && <span className="basis-full text-ink-2">{row.staffNote}</span>}
							</span>
						</ReservationLine>
					))}
				</ul>
			)}
			{rows.length > CARE && (
				<LinkButton
					variant="quiet"
					className="self-start"
					to={`/app/${store.id}/ledger/list?date=${state.serviceDate}`}>
					{t("moreLate", { n: rows.length - CARE })}
				</LinkButton>
			)}
		</Section>
	);
}

function LoadSection({ state, isToday }: { state: LedgerState; isToday: boolean }) {
	const t = useT(homeMessages);
	const shared = useT(ledgerMessages);
	const { store } = useStore();
	const { timeZone, settings } = state;
	const loads = useMemo(
		() => loadsOf(state, (ms) => Math.floor(toServiceTime(new Date(ms), timeZone, settings.dayEndHour).minute / 60)),
		[state, timeZone, settings.dayEndHour],
	);
	const courses = useMemo(() => coursesOf(state), [state]);
	return (
		<Section
			title={t("load")}
			aside={
				<LinkButton variant="quiet" to={`/app/${store.id}/print?date=${state.serviceDate}`}>
					{t("printOpen")}
				</LinkButton>
			}>
			<dl className="flex flex-col divide-y divide-line border-y border-line">
				{loads.map((period) => (
					<div key={period.id} className="flex flex-col gap-1.5 py-3">
						<dt className="flex flex-wrap items-baseline gap-x-3">
							<span className="font-semibold">{period.name}</span>
							<span className="text-section font-bold">
								{shared("summary", { groups: period.groups, covers: period.covers })}
							</span>
							{isToday && (
								<span className="text-note text-ink-3">
									{period.inHouse + period.toCome === 0
										? t("done")
										: [
												period.inHouse > 0 && t("inHouse", { n: period.inHouse }),
												period.toCome > 0 && t("toCome", { n: period.toCome }),
											]
												.filter(Boolean)
												.join("・")}
								</span>
							)}
						</dt>
						<dd className="flex flex-wrap gap-x-4 gap-y-0.5 text-note text-ink-2">
							{period.hours.map(({ hour, covers }) => (
								<span key={hour} className="whitespace-nowrap">
									{t("hour", { n: hour })}{" "}
									<span className="font-semibold text-ink">{shared("party", { n: covers })}</span>
								</span>
							))}
						</dd>
					</div>
				))}
				{courses.length > 0 && (
					<div className="flex flex-col gap-1 py-3">
						<dt className="font-semibold">{t("course")}</dt>
						{courses.map((course) => (
							<dd key={course.name} className="flex justify-between gap-3 text-note text-ink-2">
								<span>{course.name}</span>
								<span className="shrink-0 font-semibold text-ink">{t("courseCount", { n: course.count })}</span>
							</dd>
						))}
					</div>
				)}
			</dl>
		</Section>
	);
}
