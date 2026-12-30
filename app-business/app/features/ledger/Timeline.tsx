import { minuteOf } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import type { LedgerCommand } from "@shared/domain/ledger/commands";
import {
	memo,
	useCallback,
	useDeferredValue,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	type ComponentProps,
	type MouseEvent,
} from "react";
import { createPortal } from "react-dom";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { formatMinute } from "../../lib/time";
import { useLedger, useReasonText, useSeatMoves, useUnsent } from "../../offline";
import { ListRow, List, Dialog } from "../../ui";
import {
	axisWidth,
	buildAxis,
	buildLanes,
	CARD_HEIGHT,
	coversByHour,
	HEAD_HEIGHT,
	LABEL_WIDTH,
	laneAt,
	laneHeight,
	laneTops,
	minuteAt,
	minuteOfX,
	startMinuteFor,
	xOf,
	xOfMinute,
	type Axis,
	type CardItem,
	type Lane,
} from "./geometry";
import { ledgerMessages } from "./messages";
import { ReservationCard } from "./ReservationCard";
import { visualStatusOf } from "./statusStyle";
import { canPlace, tableNames, tableSetFor } from "./tableSet";
import { useCardDrag, type DropTarget } from "./useCardDrag";
import { useCardKeys } from "./useCardKeys";
import { useMoveMotion, type CardPosition } from "./useMoveMotion";

/** 見えている所の上下に余分に描く段の数。速く送っても白い帯が出ないように */
const OVERSCAN = 4;
/** 着席の登録が済んだステータス */
const SEATED: ReadonlySet<Reservation["status"]> = new Set(["seated", "paid", "left"]);

export type TimelineProps = {
	state: LedgerState;
	/** 今日の台帳だけ。ほかの日は null（いまの時刻の線と «遅れ» を出さない） */
	nowMs: number | null;
	/** 15 分の幅 */
	slotWidth: number;
	/** 時刻の部分に使える幅が決まった・変わった */
	onSpace?: (width: number) => void;
	selectedId: string | null;
	onOpen: (reservationId: string) => void;
	/** 空いている所を押した。省くと押せない */
	onCreate?: (at: { tableId: string; minute: number }) => void;
	/** 札を動かした。省くと動かせない */
	onMove?: (
		command: LedgerCommand,
		reservation: Reservation,
		to: { tableIds: readonly string[]; startMs: number } | null,
	) => void;
};

export function Timeline({ state, nowMs, slotWidth, onSpace, selectedId, onOpen, onCreate, onMove }: TimelineProps) {
	const t = useT(ledgerMessages);
	const reasonText = useReasonText();
	const ledger = useLedger();
	const scrollRef = useRef<HTMLDivElement>(null);
	const axis = useMemo(() => buildAxis(state, slotWidth), [state, slotWidth]);
	const { lanes, unassigned } = useMemo(() => buildLanes(state, axis), [state, axis]);
	const tops = useMemo(() => laneTops(lanes), [lanes]);
	const lanesHeight = tops.at(-1)!;
	const bandHeight = unassigned.rows > 0 ? laneHeight(unassigned.rows) : 0;
	const width = axisWidth(axis);
	const [isMoreOpen, setIsMoreOpen] = useState(false);

	const visible = useVisibleLanes(scrollRef, tops, HEAD_HEIGHT + bandHeight);
	const unsent = useUnsent();
	const moves = useSeatMoves();
	const movedFrom = useMemo(
		() =>
			new Map(
				moves
					.filter((move) => move.serviceDate === state.serviceDate)
					.map((move) => [move.reservationId, tableNames(state, move.from) || t("unassigned")]),
			),
		[moves, state, t],
	);
	const positions = useMemo(
		() => cardPositions(axis, lanes, tops, bandHeight, unassigned.cards),
		[axis, lanes, tops, bandHeight, unassigned.cards],
	);
	const droppedRef = useRef<string | null>(null);
	useMoveMotion(scrollRef, positions, `${state.serviceDate}:${slotWidth}:${axis.startMinute}`, droppedRef);
	useStartPosition(scrollRef, axis, nowMs);
	useLayoutEffect(() => {
		const element = scrollRef.current;
		if (!element || !onSpace) return;
		const measure = () => onSpace(element.clientWidth - LABEL_WIDTH);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, [onSpace]);
	const onKeyDown = useCardKeys(scrollRef, positions, selectedId, {
		labelWidth: LABEL_WIDTH,
		headHeight: HEAD_HEIGHT,
		bandHeight,
		cardHeight: CARD_HEIGHT,
	});
	const helpId = useId();

	const commandFor = useCallback(
		(reservation: Reservation, target: DropTarget): LedgerCommand | null => {
			const base = { lockNo: reservation.lockNo };
			const current = state.seats[reservation.id] ?? [];
			if (target.kind === "unassigned") {
				return current.length === 0 ? null : { type: "seating.unassign", reservationId: reservation.id, base };
			}
			const lane = lanes[target.laneIndex];
			if (!lane) return null;
			const range = { startMs: target.startMs, endMs: target.startMs + (reservation.endMs - reservation.startMs) };
			const isSameTable = current.some((seat) => seat.tableId === lane.table.id);
			// 同じ卓の中で時刻だけを動かすときは、つなげた卓の組を保つ
			const tableIds = isSameTable
				? current.map((seat) => seat.tableId)
				: tableSetFor(state, lane.table.id, reservation.partySize, range, reservation.id);
			if (isSameTable && target.isSameTime) return null;
			return {
				type: "seating.assign",
				reservationId: reservation.id,
				tableIds,
				...(target.isSameTime ? {} : { startMs: target.startMs }),
				base,
			};
		},
		[lanes, state],
	);

	const { drag, ghostRef, handlers } = useCardDrag(scrollRef, {
		axis,
		tops,
		bandHeight,
		slotMinutes: state.settings.slotMinutes,
		findReservation: (id) => state.reservations[id],
		canLift: (reservation) => onMove !== undefined && !["left", "no_show"].includes(reservation.status),
		canRetime: (reservation) => ["hold", "requested", "confirmed"].includes(reservation.status),
		onDrop: (reservation, target) => {
			const command = commandFor(reservation, target);
			if (!command) return false;
			const isAccepted = ledger.preview(command, state.serviceDate).ok;
			if (isAccepted) droppedRef.current = reservation.id;
			onMove?.(
				command,
				reservation,
				command.type === "seating.assign"
					? { tableIds: command.tableIds, startMs: command.startMs ?? reservation.startMs }
					: null,
			);
			return isAccepted;
		},
	});

	const timeOf = useCallback((ms: number) => formatMinute(minuteAt(axis, ms)), [axis]);
	const liftedId = drag?.reservation.id ?? null;
	const target = drag?.target ?? null;
	const lifted = drag?.reservation ?? null;
	const dragStartMs = target?.kind === "table" ? target.startMs : lifted?.startMs;
	const fitStartMs = useDeferredValue(dragStartMs);
	const fits = useMemo(() => {
		if (!lifted || fitStartMs === undefined) return null;
		const range = { startMs: fitStartMs, endMs: fitStartMs + (lifted.endMs - lifted.startMs) };
		return new Set(
			lanes
				.slice(visible.first, visible.last + 1)
				.filter((lane) => canPlace(state, lifted, lane.table.id, range))
				.map((lane) => lane.table.id),
		);
	}, [lifted, fitStartMs, lanes, state, visible.first, visible.last]);
	const aim = useMemo(() => {
		if (!lifted || !target) return null;
		const command = commandFor(lifted, target);
		if (!command) return { command, text: "" };
		const text =
			command.type === "seating.assign"
				? t("moveTo", {
						table: tableNames(state, command.tableIds),
						time: timeOf(command.startMs ?? lifted.startMs),
					})
				: t("toUnassigned");
		return { command, text };
	}, [lifted, target, commandFor, state, t, timeOf]);
	// 規則を全部当てる判定は 1 回に数ミリ秒かかる。指が動いている間は «空いているか» だけで色を決め、
	// 指が止まってから «なぜ置けないか» を出す
	const settled = useSettled(aim?.command ?? null, 80);
	const judged = useMemo(
		() => (settled ? ledger.preview(settled, state.serviceDate) : null),
		[settled, ledger, state.serviceDate],
	);
	const isAimOpen = target?.kind !== "table" || (fits?.has(lanes[target.laneIndex]?.table.id ?? "") ?? true);
	const isAimOk = aim?.command && settled === aim.command && judged ? judged.ok : isAimOpen;
	const aimText =
		aim?.command && settled === aim.command && judged && !judged.ok ? reasonText(judged.reason, state) : aim?.text;

	const createAt = (event: MouseEvent) => {
		if (!onCreate || (event.target as HTMLElement).closest("button, [data-lane-label]")) return;
		const box = event.currentTarget.getBoundingClientRect();
		const lane = lanes[laneAt(tops, event.clientY - box.top)];
		const x = event.clientX - box.left - LABEL_WIDTH;
		if (!lane || x < 0) return;
		const minute = minuteOfX(axis, x - axis.slotWidth / 2, state.settings.slotMinutes);
		onCreate({ tableId: lane.table.id, minute: Math.max(axis.startMinute, minute) });
	};
	// 時計をそのまま渡すと、15 秒ごとに見えている段をすべて描き直す。状態が変わるのは分の単位
	const minuteMs = Math.floor((nowMs ?? 0) / 60_000) * 60_000;
	const cardProps = useCallback(
		(item: CardItem): ComponentProps<typeof ReservationCard> => ({
			reservation: item.reservation,
			...visualStatusOf(item.reservation, minuteMs, state.settings),
			timeLabel: timeOf(item.reservation.startMs),
			// 着席した組の帯は、実際に着席した時刻から始まる。予約の時刻と違うときは、その時刻を書く
			seatedLabel:
				SEATED.has(item.reservation.status) && minuteAt(axis, item.startMs) !== minuteAt(axis, item.reservation.startMs)
					? timeOf(item.startMs)
					: undefined,
			tableLabel: tableNames(
				state,
				(state.seats[item.reservation.id] ?? []).map((seat) => seat.tableId),
			),
			left: LABEL_WIDTH + xOf(axis, item.startMs) + 1,
			top: 4 + item.row * (CARD_HEIGHT + 4),
			width: Math.max(xOf(axis, item.endMs) - xOf(axis, item.startMs) - 2, 44),
			isSelected: item.reservation.id === selectedId,
			isLifted: item.reservation.id === liftedId,
			movedFrom: movedFrom.get(item.reservation.id),
			unsent: unsent.get(item.reservation.id),
			onOpen,
		}),
		[axis, liftedId, movedFrom, minuteMs, onOpen, selectedId, state, timeOf, unsent],
	);
	const covers = useMemo(() => coversByHour(state, axis), [state, axis]);
	const hours = Array.from(
		{ length: (axis.endMinute - axis.startMinute) / 60 },
		(_, index) => axis.startMinute + index * 60,
	);

	return (
		<section
			ref={scrollRef}
			aria-label={t("board")}
			aria-describedby={helpId}
			// 予約が 1 件も無い日も、矢印キーで送れるように
			tabIndex={0}
			onKeyDown={onKeyDown}
			data-testid="timeline"
			className="relative h-full overflow-auto overscroll-contain bg-canvas"
			{...handlers}>
			<p id={helpId} hidden>
				{t("boardHelp")}
			</p>
			<div
				className="relative bg-surface"
				style={{ width: LABEL_WIDTH + width, height: HEAD_HEIGHT + bandHeight + lanesHeight }}>
				<div
					aria-hidden
					style={{ height: HEAD_HEIGHT }}
					className="sticky top-0 z-20 border-b border-grid-hour bg-surface">
					<div className="sticky left-0 z-3 h-full w-24 border-r border-grid-hour bg-surface" />
					{hours.map((minute) => (
						// 字だけを置くと、横へ送ったときに «15:00» の頭が欠けて «5:00» に見える。その 1 時間の間は左端に留める
						<div
							key={minute}
							className="absolute top-1 text-sub leading-tight font-semibold text-ink-3"
							style={{
								left: LABEL_WIDTH + xOfMinute(axis, minute),
								width: xOfMinute(axis, Math.min(minute + 60, axis.endMinute)) - xOfMinute(axis, minute),
							}}>
							<span className="sticky left-24 inline-block pl-1 whitespace-nowrap">
								{formatMinute(minute)}
								{covers.has(minute) && (
									<span className="ml-1.5 font-normal">{t("party", { n: covers.get(minute)! })}</span>
								)}
							</span>
						</div>
					))}
					<NowMark axis={axis} nowMs={nowMs} />
				</div>
				{unassigned.rows > 0 && (
					<div
						className={cx(
							"sticky z-10 border-b border-grid-hour bg-surface-2",
							target?.kind === "unassigned" && "bg-surface-3",
						)}
						style={{ top: HEAD_HEIGHT, height: bandHeight }}>
						<GridLines axis={axis} />
						<NowLine axis={axis} nowMs={nowMs} />
						<div className="sticky left-0 z-3 flex h-[calc(100%+1px)] w-24 flex-col justify-center border-r border-b border-grid-hour bg-surface-2 px-2.5">
							<span className="font-bold">{t("unassigned")}</span>
							{unassigned.hidden.length > 0 && (
								<button
									type="button"
									onClick={() => setIsMoreOpen(true)}
									className="-mx-2.5 min-h-tap px-2.5 text-left text-sub font-medium text-link hover-fine:underline hover-fine:underline-offset-2">
									{t("more", { n: unassigned.hidden.length })}
								</button>
							)}
						</div>
						{unassigned.cards.map((item) => (
							<ReservationCard key={item.reservation.id} {...cardProps(item)} />
						))}
					</div>
				)}
				{/* 空いている所を押して入れるのは近道。キーボードと読み上げは «予約を入れる» から同じことができる */}
				<div className="relative" style={{ height: lanesHeight }} onClick={createAt}>
					<GridLines axis={axis} state={state} />
					<NowLine axis={axis} nowMs={nowMs} />
					{lanes.slice(visible.first, visible.last + 1).map((lane, offset) => (
						<LaneRow
							key={lane.table.id}
							lane={lane}
							top={tops[visible.first + offset]!}
							axis={axis}
							fit={fits ? (fits.has(lane.table.id) ? "yes" : "no") : null}
							cardProps={cardProps}
						/>
					))}
					{drag && target?.kind === "table" && aim?.command && (
						<div
							data-testid="drop-frame"
							className={cx(
								"pointer-events-none absolute z-2 h-11 rounded-s border-2",
								isAimOk ? "border-ink" : "border-dashed border-danger",
							)}
							style={{
								top: tops[target.laneIndex]! + 4,
								left: LABEL_WIDTH + xOf(axis, target.startMs) + 1,
								width: drag.width,
							}}
						/>
					)}
				</div>
			</div>
			{drag &&
				createPortal(
					<div
						ref={ghostRef}
						data-testid="drag-ghost"
						className="pointer-events-none fixed top-0 left-0 z-50 will-change-transform"
						style={{ width: drag.width }}>
						{aimText && (
							<p
								role="status"
								className={cx(
									"absolute bottom-full mb-1.5 w-max max-w-[320px] rounded-m px-2.5 py-1.5 text-note font-bold shadow-e2",
									drag.isNearRight ? "right-0" : "left-0",
									isAimOk ? "bg-toast text-on-toast" : "bg-danger text-on-danger",
								)}>
								{aimText}
							</p>
						)}
						<div className="relative h-11 rounded-s shadow-e2">
							<ReservationCard
								reservation={drag.reservation}
								{...visualStatusOf(drag.reservation, nowMs ?? 0, state.settings)}
								timeLabel={timeOf(dragStartMs ?? drag.reservation.startMs)}
								tableLabel=""
								left={0}
								top={0}
								width={drag.width}
							/>
						</div>
					</div>,
					document.body,
				)}
			<Dialog isOpen={isMoreOpen} onClose={() => setIsMoreOpen(false)} title={t("moreTitle")}>
				<List>
					{unassigned.hidden.map((reservation) => (
						<ListRow
							key={reservation.id}
							title={reservation.guestName || t("noName")}
							description={`${formatMinute(minuteOf(state, reservation.startMs))} ${t("party", { n: reservation.partySize })}`}
							onClick={() => {
								setIsMoreOpen(false);
								onOpen(reservation.id);
							}}
						/>
					))}
				</List>
			</Dialog>
		</section>
	);
}

/** 台帳の中での札の位置。描いていない段の札も数える（見える段へ入ってきた札を、元の段から動かすため） */
function cardPositions(
	axis: Axis,
	lanes: readonly Lane[],
	tops: readonly number[],
	bandHeight: number,
	unassigned: readonly CardItem[],
): CardPosition[] {
	const at = (item: CardItem, top: number): CardPosition => ({
		id: item.reservation.id,
		left: xOf(axis, item.startMs),
		top: top + item.row * (CARD_HEIGHT + 4),
	});
	const found = new Map<string, CardPosition>();
	const add = (position: CardPosition) => {
		// つなげた卓は 1 件が 2 段に出る。最初の段だけを見る
		if (!found.has(position.id)) found.set(position.id, position);
	};
	for (const item of unassigned) add(at(item, 0));
	for (const [index, lane] of lanes.entries()) for (const item of lane.cards) add(at(item, bandHeight + tops[index]!));
	return [...found.values()];
}

const LaneRow = memo(function LaneRow({
	lane,
	top,
	axis,
	fit,
	cardProps,
}: {
	lane: Lane;
	top: number;
	axis: Axis;
	/** 札を持ち上げている間、その卓に置けるか */
	fit: "yes" | "no" | null;
	/** 札の中身。札そのものを children で渡すと、送るたびに見えている段を全部描き直す */
	cardProps: (item: CardItem) => ComponentProps<typeof ReservationCard>;
}) {
	const t = useT(ledgerMessages);
	const { table } = lane;
	return (
		<div
			role="group"
			aria-label={t("tableLane", { table: table.name, max: table.maxParty })}
			data-lane={table.id}
			data-fit={fit ?? undefined}
			className="absolute inset-x-0 border-b border-grid"
			style={{ top, height: laneHeight(lane.rows) }}>
			{lane.blocks.map((block) => (
				<div
					key={block.id}
					className="absolute inset-y-0 z-1 flex items-center overflow-hidden bg-surface-3 px-2 text-sub whitespace-nowrap text-ink-3"
					style={{
						left: LABEL_WIDTH + xOf(axis, block.startMs),
						width: xOf(axis, block.endMs) - xOf(axis, block.startMs),
					}}>
					{block.reason || t("blocked")}
				</div>
			))}
			{fit === "no" && <div className="pointer-events-none absolute inset-0 bg-surface-3 opacity-70" />}
			<div
				data-lane-label
				className={cx(
					// 段の下線まで覆う。覆わないと、横へ送ったときに «いま» の線が下線のすき間から点で見える
					"sticky left-0 z-3 flex h-[calc(100%+1px)] w-24 flex-wrap content-center items-center justify-between gap-x-1 border-r border-b border-r-grid-hour border-b-grid bg-surface px-2.5",
					fit === "yes" && "outline-2 -outline-offset-2 outline-ink",
					fit === "no" && "bg-surface-3 text-ink-3",
				)}>
				<span className="max-w-full truncate leading-tight font-bold">{table.name}</span>
				<span className="shrink-0 text-sub leading-tight text-ink-3">{t("party", { n: table.maxParty })}</span>
			</div>
			{lane.cards.map((item) => (
				<ReservationCard key={item.reservation.id} {...cardProps(item)} />
			))}
		</div>
	);
});

/** 1 時間ごとに濃い線、30 分に薄い線。営業していない時間は地を灰にする */
const GridLines = memo(function GridLines({ axis, state }: { axis: Axis; state?: LedgerState }) {
	const lines = [];
	for (let minute = axis.startMinute + 30; minute <= axis.endMinute; minute += 30) lines.push(minute);
	const day = state ? closedRanges(axis, state) : [];
	return (
		<div aria-hidden className="pointer-events-none absolute inset-y-0" style={{ left: LABEL_WIDTH }}>
			{day.map(([from, to]) => (
				<div
					key={from}
					className="absolute inset-y-0 bg-surface-2"
					style={{ left: xOfMinute(axis, from), width: xOfMinute(axis, to) - xOfMinute(axis, from) }}
				/>
			))}
			{lines.map((minute) => (
				<div
					key={minute}
					className={cx("absolute inset-y-0 w-px", minute % 60 === 0 ? "bg-grid-hour" : "bg-grid")}
					style={{ left: xOfMinute(axis, minute) - 1 }}
				/>
			))}
		</div>
	);
});

function closedRanges(axis: Axis, state: LedgerState): [number, number][] {
	const weekday = new Date(`${state.serviceDate}T00:00:00Z`).getUTCDay();
	const open = state.periods
		.filter((period) => period.daysOfWeek.includes(weekday))
		.map((period): [number, number] => [period.startMinute, period.endMinute])
		.sort((a, b) => a[0] - b[0]);
	const closed: [number, number][] = [];
	let from = axis.startMinute;
	for (const [start, end] of open) {
		if (start > from) closed.push([from, start]);
		from = Math.max(from, end);
	}
	if (from < axis.endMinute) closed.push([from, axis.endMinute]);
	return closed;
}

const isOnAxis = (axis: Axis, nowMs: number | null): nowMs is number =>
	nowMs !== null && minuteAt(axis, nowMs) >= axis.startMinute && minuteAt(axis, nowMs) <= axis.endMinute;

/** 札の後ろを通す。前に出すと名前に重なって読めない */
function NowLine({ axis, nowMs }: { axis: Axis; nowMs: number | null }) {
	if (!isOnAxis(axis, nowMs)) return null;
	return (
		<div
			aria-hidden
			className="pointer-events-none absolute inset-y-0 z-1 w-0.5 bg-now"
			style={{ left: LABEL_WIDTH + xOf(axis, nowMs) - 1 }}
		/>
	);
}
function NowMark({ axis, nowMs }: { axis: Axis; nowMs: number | null }) {
	if (!isOnAxis(axis, nowMs)) return null;
	return (
		<span
			data-testid="now-mark"
			className="absolute bottom-0 z-2 -translate-x-1/2 rounded-t-s bg-now px-1.5 text-sub leading-[17px] font-bold text-now-ink"
			style={{ left: LABEL_WIDTH + xOf(axis, nowMs) }}>
			{formatMinute(Math.floor(minuteAt(axis, nowMs)))}
		</span>
	);
}

/** 変わらずに ms 経った値。まだ動いている間は null */
function useSettled<T extends object>(value: T | null, ms: number): T | null {
	const [settled, setSettled] = useState<T | null>(null);
	useEffect(() => {
		if (!value) return setSettled(null);
		const timer = setTimeout(() => setSettled(value), ms);
		return () => clearTimeout(timer);
	}, [value, ms]);
	return settled;
}

/** 見えている段だけを描く。100 卓でも、描くのは 20 段ほどで済む */
function useVisibleLanes(ref: React.RefObject<HTMLElement | null>, tops: readonly number[], offset: number) {
	const [range, setRange] = useState({ first: 0, last: 24 });
	const measure = useCallback(() => {
		const element = ref.current;
		if (!element) return;
		const from = element.scrollTop;
		const to = from + element.clientHeight - offset;
		const first = Math.max(0, laneAt(tops, from) - OVERSCAN);
		const last = Math.min(tops.length - 2, laneAt(tops, to) + OVERSCAN);
		setRange((current) => (current.first === first && current.last === last ? current : { first, last }));
	}, [ref, tops, offset]);
	useLayoutEffect(() => {
		const element = ref.current;
		if (!element) return;
		measure();
		element.addEventListener("scroll", measure, { passive: true });
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => {
			element.removeEventListener("scroll", measure);
			observer.disconnect();
		};
	}, [ref, measure]);
	return range;
}

/** 開いたときは、現在の時刻の手前の正時を左端に。倍率を変えたときは、左端の時刻を保つ */
function useStartPosition(ref: React.RefObject<HTMLElement | null>, axis: Axis, nowMs: number | null) {
	const shown = useRef<{ zeroMs: number; slotWidth: number; startMinute: number } | null>(null);
	useLayoutEffect(() => {
		const element = ref.current;
		if (!element) return;
		const before = shown.current;
		shown.current = { zeroMs: axis.zeroMs, slotWidth: axis.slotWidth, startMinute: axis.startMinute };
		if (before?.zeroMs !== axis.zeroMs) {
			element.scrollLeft =
				nowMs === null ? 0 : xOfMinute(axis, startMinuteFor(axis, nowMs, element.clientWidth - LABEL_WIDTH));
			element.scrollTop = 0;
			return;
		}
		const minute = before.startMinute + (element.scrollLeft / before.slotWidth) * 15;
		if (before.slotWidth !== axis.slotWidth || before.startMinute !== axis.startMinute) {
			element.scrollLeft = xOfMinute(axis, minute);
		}
	}, [ref, axis, nowMs]);
	useEffect(() => () => void (shown.current = null), []);
}
