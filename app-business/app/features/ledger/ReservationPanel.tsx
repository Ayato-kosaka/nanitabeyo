import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { isFromMedia } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { availableActions, type ReservationAction } from "@shared/domain/reservationStatus";
import { permissionFor } from "@shared/domain/ledger/commands";
import { ChevronDown, Lock, Phone, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { formatPhone } from "../../lib/phone";
import { useStore } from "../../lib/store";
import { formatTime } from "../../lib/time";
import { actionDoneMessages, actionMessages } from "../../offline/commandText";
import {
	Button,
	ChipGroup,
	Dialog,
	EmptyState,
	Facts,
	IconButton,
	LinkButton,
	Menu,
	Sheet,
	type MenuItem,
} from "../../ui";
import { uiMessages } from "../../ui/messages";
import { useSeatMoves, useToday, useUnsent } from "../../offline";
import { lockMessages } from "./detail/messages";
import { ledgerMessages, sourceMessages } from "./messages";
import { cardClass, nameClass, statusMessages, visualStatusOf } from "./statusStyle";
import { needsTable, SeatPicker, useAnotherTable } from "./SeatPicker";
import { TablePicker } from "./TablePicker";
import { useGuestLabel } from "./useGuestLabel";
import { tableNames } from "./tableSet";
import { useLedgerActions } from "./useLedgerActions";
import { useIsPhone } from "../../lib/useMediaQuery";

/** いまの状態で、次に押すことが多い 1 つ。残りは 「その他」 に入れる */
const NEXT_ACTION: Partial<Record<Reservation["status"], readonly ReservationAction[]>> = {
	hold: ["confirm"],
	requested: ["confirm", "decline"],
	confirmed: ["seat"],
	seated: ["pay", "leave"],
	paid: ["leave"],
};

/**
 * 右の詳細（スマホでは下からの面）。台帳を触りながら 1 件を見て、次の 1 手を押す所。
 * 細かい直しは予約の画面（reservations/:id）でする。
 */
export function ReservationPanel({
	state,
	reservationId,
	nowMs,
	onClose,
}: {
	state: LedgerState;
	reservationId: string;
	nowMs: number;
	onClose: () => void;
}) {
	const t = useT(ledgerMessages);
	const ui = useT(uiMessages);
	const isPhone = useIsPhone();
	useEffect(() => {
		if (isPhone) return;
		// 前に開いている窓は、自分で Esc を受け取って preventDefault する
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape" && !event.defaultPrevented) onClose();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [isPhone, onClose]);
	const titleRef = useRef<HTMLHeadingElement>(null);
	useLayoutEffect(() => {
		const card = document.activeElement;
		// キーボードで開いたときのみ、詳細へ焦点を移し、閉じたら元の予約へ戻す
		if (isPhone || !(card instanceof HTMLElement) || !card.matches("[data-card]:focus-visible")) return;
		titleRef.current?.focus();
		return () => card.focus({ preventScroll: true });
		// 開いたときの 1 回だけ
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	const reservation = state.reservations[reservationId];
	const guestLabel = useGuestLabel();
	const title = reservation ? guestLabel(reservation) : t("reservationGone");
	const isGone = !reservation || reservation.status === "deleted";
	const body = isGone ? (
		<EmptyState title={t("reservationGone")} body={t("reservationGoneBody")} />
	) : (
		<Detail state={state} reservation={reservation} nowMs={nowMs} />
	);
	const footer = isGone ? null : <ReservationActions state={state} reservation={reservation} nowMs={nowMs} />;
	if (isPhone) {
		return (
			<Sheet isOpen onClose={onClose} title={title} footer={footer}>
				{body}
			</Sheet>
		);
	}
	return (
		<aside
			aria-label={title}
			data-testid="reservation-panel"
			data-side-panel
			className="flex w-panel shrink-0 flex-col border-l border-line bg-surface">
			<header className="flex items-start gap-1 py-2 pr-2 pl-4">
				<h2
					ref={titleRef}
					tabIndex={-1}
					className={cx("min-w-0 flex-1 py-2.5 text-title leading-tight font-bold [overflow-wrap:anywhere]")}>
					{title}
				</h2>
				<IconButton label={ui("close")} onClick={onClose}>
					<X aria-hidden className="size-5" />
				</IconButton>
			</header>
			<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">{body}</div>
			{footer && <footer className="flex flex-wrap items-start gap-2 border-t border-line p-3">{footer}</footer>}
		</aside>
	);
}

function Detail({ state, reservation, nowMs }: { state: LedgerState; reservation: Reservation; nowMs: number }) {
	const t = useT(ledgerMessages);
	const source = useT(sourceMessages);
	const statusText = useT(statusMessages);
	const { can } = useStore();
	const { run } = useLedgerActions(state.serviceDate);
	const [isPicking, setIsPicking] = useState(false);
	const { status, lateMinutes } = visualStatusOf(reservation, nowMs, state.settings);
	const tableIds = (state.seats[reservation.id] ?? []).map((seat) => seat.tableId);
	const time = (ms: number) => formatTime(ms, state.timeZone, state.settings.dayEndHour);
	const courses = state.courseLines[reservation.id] ?? [];
	const canMove = can("seating:write") && !["left", "no_show", "cancelled"].includes(reservation.status);
	const name = useGuestLabel()(reservation);
	const moved = useSeatMoves().find((move) => move.reservationId === reservation.id);
	const lockReason = useT(lockMessages);
	const unsent = useUnsent().get(reservation.id);
	const stay = Math.round((reservation.endMs - reservation.startMs) / 60_000);

	const items: { label: string; value: ReactNode }[] = [
		{
			label: t("time"),
			value: (
				<span className="text-section font-bold">
					{time(reservation.startMs)}〜{time(reservation.endMs)}
					<span className="ml-2 text-note font-normal text-ink-3">{t("minutesLong", { n: stay })}</span>
				</span>
			),
		},
		{
			label: t("partyLabel"),
			value: (
				<span className="text-section font-bold">
					{t("party", { n: reservation.partySize })}
					{reservation.childCount > 0 && (
						<span className="ml-2 text-note font-normal text-ink-3">
							{t("children", { n: reservation.childCount })}
						</span>
					)}
				</span>
			),
		},
		{
			label: t("table"),
			value: (
				<span className="flex items-center gap-2">
					<span className="inline-flex min-w-0 items-center gap-1.5 text-section font-bold">
						{reservation.lockKind !== "none" && <Lock aria-label={t("locked")} className="size-4 shrink-0" />}
						{tableIds.length > 0 ? tableNames(state, tableIds) : t("notDecided")}
						{moved && (
							<span className="text-note font-semibold text-ink-2">
								{t("movedFrom", { table: tableNames(state, moved.from) || t("unassigned") })}
							</span>
						)}
					</span>
					{canMove && (
						<Button className="-my-2 ml-auto" onClick={() => setIsPicking(true)}>
							{t("changeTable")}
						</Button>
					)}
				</span>
			),
		},
	];
	if (reservation.lockKind !== "none" && reservation.lockReason && canMove) {
		items.push({
			label: t("locked"),
			value: <span className="text-note text-ink-2">{lockReason(reservation.lockReason)}</span>,
		});
	}
	if (reservation.lateMinutes && status === "confirmed") {
		items.push({ label: t("lateNoticeLabel"), value: t("minutesLong", { n: reservation.lateMinutes }) });
	}
	const more: { label: string; value: ReactNode }[] = [
		{
			label: t("phone"),
			value: !can("guest:read_contact") ? (
				<span className="text-ink-3">{t("hiddenContact")}</span>
			) : reservation.guestPhoneE164 ? (
				<a
					href={`tel:${reservation.guestPhoneE164}`}
					className="-my-2 inline-flex min-h-tap items-center gap-2 font-medium text-link hover-fine:underline hover-fine:underline-offset-4">
					<Phone aria-hidden className="size-4" />
					{formatPhone(reservation.guestPhoneE164)}
				</a>
			) : (
				<span className="text-ink-3">{t("noPhone")}</span>
			),
		},
		...(courses.length > 0
			? [{ label: t("course"), value: courses.map((line) => `${line.name} × ${line.quantity}`).join("、") }]
			: []),
		...(reservation.guestRequest ? [{ label: t("request"), value: reservation.guestRequest }] : []),
		...(reservation.staffNote ? [{ label: t("staffNote"), value: reservation.staffNote }] : []),
		...(reservation.occasion ? [{ label: t("occasion"), value: reservation.occasion }] : []),
		{
			label: t("source"),
			value: [...new Set([source(reservation.source), reservation.sourceMedia])].filter(Boolean).join(" "),
		},
		{ label: t("code"), value: reservation.code },
	];
	return (
		<div className="flex flex-col gap-4">
			<p>
				<span
					data-testid="panel-status"
					className={cx(
						"inline-block rounded-s border-[1.5px] px-2 py-0.5 text-note font-bold",
						cardClass[status],
						nameClass(status),
					)}>
					{statusText(status, { n: lateMinutes })}
				</span>
				{unsent && (
					<span className="ml-2 rounded-s border border-line-strong px-2 py-0.5 text-note font-bold">
						{t(unsent === "new" ? "unsentNew" : "unsentChanged")}
					</span>
				)}
			</p>
			{reservation.allergies.length > 0 && (
				<p className="rounded-m border-[1.5px] border-allergy bg-allergy-bg px-3 py-2 text-allergy">
					<span className="text-sub font-semibold">{t("allergy")}</span>
					<span className="block text-section font-bold">{reservation.allergies.join("・")}</span>
				</p>
			)}
			<Facts items={items} />
			<div className="border-t border-line pt-4">
				<Facts items={more} />
			</div>
			<TablePicker
				state={state}
				reservation={reservation}
				isOpen={isPicking}
				onClose={() => setIsPicking(false)}
				onPick={(command, tableIds_) => {
					setIsPicking(false);
					void run(command, { done: t("moved", { name, to: tableNames(state, tableIds_) }) });
				}}
			/>
		</div>
	);
}

/** 状態を変えるボタン。次に押すことの多い手を前に、残りを 「その他」 に */
export function ReservationActions({
	state,
	reservation,
	nowMs,
	hasEditLink = true,
}: {
	state: LedgerState;
	reservation: Reservation;
	nowMs: number;
	/** 予約の画面の中では、自分への入口を出さない */
	hasEditLink?: boolean;
}) {
	const t = useT(ledgerMessages);
	const action = useT(actionMessages);
	const actionDone = useT(actionDoneMessages);
	const { can, canPress, store } = useStore();
	const { run } = useLedgerActions(state.serviceDate);
	const today = useToday();
	const [isCancelling, setIsCancelling] = useState(false);
	const [isSeating, setIsSeating] = useState(false);
	const anotherTable = useAnotherTable();
	const base = { lockNo: reservation.lockNo };
	const name = useGuestLabel()(reservation);
	const commandOf = (key: ReservationAction): LedgerCommand => ({
		type: "reservation.action",
		id: reservation.id,
		action: key,
		base,
	});
	const allowed = useMemo(
		() =>
			availableActions({
				status: reservation.status,
				startAtMs: reservation.startMs,
				nowMs,
				isFromMedia: isFromMedia(reservation),
			}),
		[reservation, nowMs],
	)
		// 先の日の予約に «着席する» を出しても、押し間違いにしかならない
		.filter((key) => key !== "seat" || reservation.serviceDate <= today)
		.filter((key) => canPress(permissionFor({ type: "reservation.action", id: reservation.id, action: key, base })));
	const press = (key: ReservationAction) => {
		if (key === "cancel") return setIsCancelling(true);
		if (key === "seat" && needsTable(state, reservation)) return setIsSeating(true);
		void run(commandOf(key), {
			done: actionDone(key, { name }),
			alternative: anotherTable(key, () => setIsSeating(true)),
		});
	};
	const next = (NEXT_ACTION[reservation.status] ?? []).filter((key) => allowed.includes(key));
	const canWrite = can("reservation:write");
	const isWaiting = reservation.status === "confirmed";
	const isSeated = reservation.status === "seated" || reservation.status === "paid";
	const step = state.settings.slotMinutes;
	const extend = (minutes: number): MenuItem => ({
		key: `extend-${minutes}`,
		label: t(minutes > 0 ? "extend" : "shorten", { n: Math.abs(minutes) }),
		onSelect: () =>
			void run(
				{ type: "reservation.extend", id: reservation.id, endMs: reservation.endMs + minutes * 60_000, base },
				{ done: t(minutes > 0 ? "extend" : "shorten", { n: Math.abs(minutes) }) },
			),
	});
	const isLocked = reservation.lockKind !== "none";
	const groups = [
		{
			items: [
				...(canWrite && isWaiting
					? [
							{
								key: "arrived",
								label: t(reservation.arrivedMs === null ? "arrived" : "notArrived"),
								onSelect: () =>
									void run({
										type: "reservation.mark",
										id: reservation.id,
										mark: "arrived",
										isOn: reservation.arrivedMs === null,
										base,
									}),
							},
						]
					: []),
				...(canWrite && (isWaiting || isSeated) ? [extend(step), extend(-step)] : []),
				...(can("seating:write") && (isWaiting || isSeated) && (state.seats[reservation.id] ?? []).length > 0
					? [
							{
								key: "lock",
								label: t(isLocked ? "unlock" : "lock"),
								onSelect: () =>
									void run({
										type: "seating.lock",
										reservationId: reservation.id,
										lock: isLocked ? "none" : "table",
										base,
									}),
							},
						]
					: []),
			],
		},
		{
			items: allowed
				.filter((key) => !next.includes(key) && key !== "submit")
				.map((key) => ({
					key,
					label: action(key),
					isDanger: ["cancel", "no_show", "delete", "decline"].includes(key),
					onSelect: () => press(key),
				})),
		},
	].filter((group) => group.items.length > 0);
	return (
		<>
			{next.map((key, index) => (
				<Button
					key={key}
					size="l"
					// 台帳の «予約を登録する» と並ぶ。主ボタンの色は 1 画面に 1 か所だけにする
					variant={index === 0 ? "action" : "secondary"}
					className="flex-1"
					onClick={() => press(key)}>
					{action(key)}
				</Button>
			))}
			{groups.length > 0 && (
				<Menu
					label={t("moreActions")}
					align="end"
					side="top"
					groups={groups}
					trigger={
						<Button
							size="l"
							className={cx(next.length === 0 && "flex-1")}
							icon={<ChevronDown aria-hidden className="order-1 size-4" />}>
							{t("moreActions")}
						</Button>
					}
				/>
			)}
			{hasEditLink && (
				<LinkButton
					isFullWidth
					variant="quiet"
					to={`/app/${store.id}/reservations/${reservation.id}?date=${state.serviceDate}`}>
					{canWrite ? t("edit") : t("openFull")}
				</LinkButton>
			)}
			<SeatPicker state={state} reservation={reservation} isOpen={isSeating} onClose={() => setIsSeating(false)} />
			<CancelDialog
				name={name}
				isOpen={isCancelling}
				onClose={() => setIsCancelling(false)}
				onConfirm={(cancelledBy) => {
					setIsCancelling(false);
					void run(
						{ type: "reservation.action", id: reservation.id, action: "cancel", cancelledBy, base },
						{ done: actionDone("cancel", { name }) },
					);
				}}
			/>
		</>
	);
}

/** 取り消しは元に戻せるが、どちらの都合かでキャンセル料とお客様への文面が変わるので、必ず聞く */
function CancelDialog({
	name,
	isOpen,
	onClose,
	onConfirm,
}: {
	name: string;
	isOpen: boolean;
	onClose: () => void;
	onConfirm: (by: "guest" | "store") => void;
}) {
	const t = useT(ledgerMessages);
	const ui = useT(uiMessages);
	const [by, setBy] = useState<"guest" | "store">("guest");
	return (
		<Dialog
			isOpen={isOpen}
			onClose={onClose}
			title={t("cancelTitle", { name })}
			footer={
				<>
					<Button onClick={onClose}>{ui("back")}</Button>
					<Button variant="danger" onClick={() => onConfirm(by)}>
						{t("cancelSubmit")}
					</Button>
				</>
			}>
			<div className="flex flex-col gap-2">
				<p className="font-semibold">{t("cancelWho")}</p>
				<ChipGroup
					label={t("cancelWho")}
					value={by}
					onChange={setBy}
					options={[
						{ value: "guest", label: t("byGuest") },
						{ value: "store", label: t("byStore") },
					]}
				/>
			</div>
		</Dialog>
	);
}
