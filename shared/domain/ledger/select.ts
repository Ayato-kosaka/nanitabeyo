/**
 * #2194 台帳から «いま何が埋まっているか» を読む。
 *
 * 【設計】空席の判定（availability.ts）と配席（seating.ts）へ渡す材料を作る所はここだけ。
 * 画面の «空き時間の表»・客の予約ページ・decide が同じ材料で同じ答えを出す。
 */
import {
	courseCoversPeriod,
	courseProblemOn,
	findSlots,
	judgeStart,
	periodAt,
	periodsFor,
	rejectCourse,
	type AvailabilityCourse,
	type AvailabilityDay,
	type AvailabilityQuery,
	type AvailabilityResult,
	type AvailabilityRules,
	type BookingChannel,
	type CourseProblem,
	type MoveProposal,
	type ProposedMove,
	type StartJudgement,
} from "../availability";
import { isOccupying } from "../reservationStatus";
import {
	DEFAULT_SEATING_LIMITS,
	SeatingPlan,
	type SeatingBooking,
	type SeatingLimits,
	type SeatingMove,
	type SeatingRequest,
} from "../seating";
import { toInstant, toServiceTime } from "../serviceDate";
import type { CourseOrder } from "./commands";
import type {
	DayReport,
	LedgerCourse,
	LedgerState,
	LedgerTable,
	Reservation,
	ReservationSource,
	SeatAssignment,
	WaitlistEntry,
} from "./types";

const MINUTE = 60_000;
type Range = { startMs: number; endMs: number };
export const overlapsRange = (a: Range, b: Range) => a.startMs < b.endMs && b.startMs < a.endMs;

export const serviceDateOf = (state: LedgerState, ms: number): string =>
	toServiceTime(new Date(ms), state.timeZone, state.settings.dayEndHour).serviceDate;
export const minuteOf = (state: LedgerState, ms: number): number =>
	toServiceTime(new Date(ms), state.timeZone, state.settings.dayEndHour).minute;

/** この営業日の予約（時間の重なる前後の日の分を除く） */
export function reservationsOfDay(state: LedgerState): Reservation[] {
	return Object.values(state.reservations)
		.filter((r) => r.serviceDate === state.serviceDate)
		.sort((a, b) => a.startMs - b.startMs || compare(a.id, b.id));
}
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const seatsOf = (state: LedgerState, id: string): readonly SeatAssignment[] => state.seats[id] ?? [];
export const tableIdsOf = (state: LedgerState, id: string): readonly string[] =>
	seatsOf(state, id).map((seat) => seat.tableId);
export const isFromMedia = (r: Pick<Reservation, "source">) => r.source === "site_controller";

/** 予約が卓を使っている時間。早く着いた・延ばした分は卓割りの行に出る */
export function occupiedRange(state: LedgerState, r: Reservation): Range {
	const seats = seatsOf(state, r.id);
	if (seats.length === 0) return { startMs: r.startMs, endMs: r.endMs };
	let startMs = Infinity;
	let endMs = -Infinity;
	for (const seat of seats) {
		if (seat.startMs < startMs) startMs = seat.startMs;
		if (seat.endMs > endMs) endMs = seat.endMs;
	}
	return { startMs, endMs };
}

const isDayLocked = (state: LedgerState) => state.day?.state === "frozen" || state.day?.state === "closed";

/** 店の人が «この組を動かしてよい» と言えば動かせるか。座っている組・卓を固定した組・貸切は動かさない */
export function isReleasable(state: LedgerState, r: Reservation): boolean {
	return (
		r.status !== "seated" &&
		r.status !== "paid" &&
		r.lockKind !== "table" &&
		!r.isPrivateHire &&
		r.serviceDate === state.serviceDate
	);
}
/** 自動配席が動かしてよいか。締めた日・来店の直前・自動配席を切っている店では、誰も動かさない */
export function isAutoMovable(state: LedgerState, r: Reservation, nowMs: number): boolean {
	return (
		isReleasable(state, r) &&
		state.settings.autoAssignEnabled &&
		!isDayLocked(state) &&
		r.startMs - nowMs > state.settings.lockMinutesBeforeStart * MINUTE
	);
}

/** 配席の確定後に移せるのは、来店のこの時間前までの予約（#2302） */
const CONFIRMED_MOVE_MINUTES = 60;
/**
 * #2302 【設計】配席の確定後でも、スタッフが確認すれば移せる予約か。
 * 確定後は、印刷した一覧と準備した席に合わせて営業しているので、確認なしに移す isAutoMovable とは分ける。
 * 店舗に到着した客と、来店の直前の予約は、案内する席をもう伝えていることがあるので移さない
 */
export function isMovableOnConfirm(state: LedgerState, r: Reservation, nowMs: number): boolean {
	const minutes = Math.max(CONFIRMED_MOVE_MINUTES, state.settings.lockMinutesBeforeStart);
	return (
		isReleasable(state, r) &&
		state.day?.state === "frozen" &&
		state.settings.autoAssignEnabled &&
		r.arrivedMs === null &&
		r.startMs - nowMs >= minutes * MINUTE
	);
}

export type PlanOptions = {
	nowMs: number;
	exceptIds?: ReadonlySet<string>;
	/** 誰も動かさない前提で見る */
	isFrozen?: boolean;
	/** 配席の確定後に、スタッフの確認を条件として移せる予約を動かして見る（#2302） */
	asksToMove?: boolean;
	/** スタッフが確認した移動。この予約だけを、この卓へだけ動かせる（#2302） */
	confirmedMoves?: readonly ProposedMove[];
	/** 卓がまだ決まっていない予約のぶんも席を取っておく。忘れると、未配置の数だけ売りすぎる */
	countsUnassigned?: boolean;
	/** いまある予約と重ならない «押さえ» を足す */
	extra?: readonly SeatingBooking[];
};

function seatTypeWish(state: LedgerState, r: Reservation): string | null {
	if (r.seatTypeId) return r.seatTypeId;
	if (r.lockKind !== "seat_type") return null;
	const tableId = seatsOf(state, r.id)[0]?.tableId;
	return (tableId && state.tables[tableId]?.seatTypeId) || null;
}

const NOWHERE = "-";
/** どれも満たす ID。空の一覧は «どこでもよい» の意味なので、両立しないときは在りえない ID にする */
function commonIds(lists: readonly (readonly string[])[]): readonly string[] {
	const limited = lists.filter((list) => list.length > 0);
	if (limited.length === 0) return [];
	const common = limited.reduce((a, b) => a.filter((id) => b.includes(id)));
	return common.length > 0 ? common : [NOWHERE];
}

/** 配席は «使える卓» の集まりごとに候補を覚えるので、同じ集まりは使い回す */
const courseTables = new WeakMap<LedgerState["tables"], Map<string, ReadonlySet<string>>>();
/** 個室だけのコースのように、席の種類を限ったコースが使える卓。限っていなければ undefined */
export function tablesForCourses(
	state: LedgerState,
	courses: readonly { courseId: string | null }[],
): ReadonlySet<string> | undefined {
	if (courses.length === 0) return undefined;
	const seatTypeIds = commonIds(
		courses.map(({ courseId }) => (courseId && state.courses[courseId]?.seatTypeIds) || []),
	);
	if (seatTypeIds.length === 0) return undefined;
	const known = courseTables.get(state.tables) ?? new Map<string, ReadonlySet<string>>();
	courseTables.set(state.tables, known);
	const key = seatTypeIds.join("|");
	const tables =
		known.get(key) ??
		new Set(activeTables(state).flatMap((table) => (seatTypeIds.includes(table.seatTypeId) ? [table.id] : [])));
	known.set(key, tables);
	return tables;
}
/** 席を動かすときに守る、予約ごとの席の条件（客の希望・店の固定・コースが使える席） */
export const seatNeedOf = (state: LedgerState, r: Reservation) => ({
	seatTypeId: seatTypeWish(state, r),
	allowedTableIds: tablesForCourses(state, state.courseLines[r.id] ?? []),
});

/** 終わりに片付けの時間を足した «次の組が入れない時間» */
function seatingItem(
	state: LedgerState,
	r: Reservation,
	range: Range,
	isFixed: boolean,
): Omit<SeatingBooking, "tableIds"> {
	return {
		id: r.id,
		partySize: r.partySize,
		startMs: range.startMs,
		endMs: range.endMs + state.settings.turnoverMinutes * MINUTE,
		...seatNeedOf(state, r),
		isFixed,
		isReluctant: isFromMedia(r),
	};
}

export const activeTables = (state: LedgerState): LedgerTable[] =>
	Object.values(state.tables).filter((table) => table.isActive);

export type LedgerPlan = {
	plan: SeatingPlan;
	/** 席を取っておいただけで、まだ卓割りの無い予約 */
	virtualIds: ReadonlySet<string>;
};

export function buildPlan(state: LedgerState, options: PlanOptions): LedgerPlan {
	const { nowMs } = options;
	const confirmed = new Map(options.confirmedMoves?.map((move) => [move.reservationId, move.to]));
	const isMovable = (r: Reservation) => {
		if (options.isFrozen) return false;
		if (options.confirmedMoves) return confirmed.has(r.id) && isMovableOnConfirm(state, r, nowMs);
		return options.asksToMove ? isMovableOnConfirm(state, r, nowMs) : isAutoMovable(state, r, nowMs);
	};
	const bookings: SeatingBooking[] = [];
	const unassigned: Reservation[] = [];
	for (const r of Object.values(state.reservations)) {
		if (!isOccupying(r.status) || options.exceptIds?.has(r.id)) continue;
		const tableIds = tableIdsOf(state, r.id);
		if (tableIds.length === 0) {
			if (options.countsUnassigned && !r.isPrivateHire) unassigned.push(r);
			continue;
		}
		const item = seatingItem(state, r, occupiedRange(state, r), !isMovable(r));
		const to = confirmed.get(r.id);
		const { allowedTableIds: allowed } = item;
		const allowedTableIds = to ? new Set(to.filter((id) => !allowed || allowed.has(id))) : allowed;
		bookings.push({ ...item, allowedTableIds, tableIds });
	}
	const plan = new SeatingPlan({
		tables: activeTables(state),
		groups: state.groups,
		blocks: Object.values(state.blocks),
		bookings: options.extra ? [...bookings, ...options.extra] : bookings,
	});
	const virtualIds = new Set<string>();
	unassigned.sort((a, b) => b.partySize - a.partySize || a.startMs - b.startMs || compare(a.id, b.id));
	for (const r of unassigned) {
		const item = seatingItem(state, r, { startMs: r.startMs, endMs: r.endMs }, false);
		// 置けない分は «すでにあふれている» ので、ほかの予約を断る理由にしない
		const placed = plan.tryPlace(item, { maxMoves: 0, maxSteps: DEFAULT_SEATING_LIMITS.maxSteps });
		if (!placed.ok) continue;
		plan.apply(item, placed);
		virtualIds.add(r.id);
	}
	return { plan, virtualIds };
}

export function coversAt(state: LedgerState, exceptId?: string): (Range & { partySize: number })[] {
	return Object.values(state.reservations)
		.filter((r) => isOccupying(r.status) && r.id !== exceptId)
		.map((r) => ({ ...occupiedRange(state, r), partySize: r.partySize }));
}

/** そのコースがその日に出る数 */
export function soldCount(state: LedgerState, courseId: string, exceptId?: string): number {
	let count = 0;
	for (const [reservationId, lines] of Object.entries(state.courseLines)) {
		const r = state.reservations[reservationId];
		if (!r || reservationId === exceptId || r.serviceDate !== state.serviceDate) continue;
		if (!isOccupying(r.status) && r.status !== "left") continue;
		for (const line of lines) if (line.courseId === courseId) count += line.quantity;
	}
	return count;
}

export function rulesOf(
	state: LedgerState,
	options: { isStoreOffline?: boolean; ignoresLead?: boolean; nowMs: number },
): AvailabilityRules {
	const s = state.settings;
	const isSameDay = serviceDateOf(state, options.nowMs) === state.serviceDate;
	const isPausedByGuard = !!options.isStoreOffline && s.offlineWebGuard === "pause_same_day" && isSameDay;
	return {
		timeZone: state.timeZone,
		slotMinutes: s.slotMinutes,
		defaultDurationMinutes: s.defaultDurationMinutes,
		turnoverMinutes: s.turnoverMinutes,
		webEnabled: s.webEnabled && !isPausedByGuard,
		webPausedUntilMs: s.webPausedUntilMs,
		webMinParty: s.webMinParty,
		webMaxParty: s.webMaxParty,
		webLeadMinutes: options.ignoresLead ? 0 : s.webLeadMinutes,
		webMaxDaysAhead: s.webMaxDaysAhead,
		arrivalMaxGroups: s.arrivalMaxGroups,
		arrivalMaxCovers: s.arrivalMaxCovers,
		concurrentMaxCovers: s.concurrentMaxCovers,
		earlyMinPartyDays: s.earlyMinPartyDays,
		holidayRule: s.holidayRule,
		keepFreeTables: options.isStoreOffline && s.offlineWebGuard === "keep_last" ? s.offlineMinFreeTables : 0,
		periods: state.periods,
		durationRules: state.durationRules,
	};
}

/** 1 つの予約に違うコースが混ざるとき、全部を同時に満たす 1 つの条件にする */
function mergeCourses(courses: readonly LedgerCourse[]): AvailabilityCourse | null {
	if (courses.length === 0) return null;
	const durations = courses.flatMap((c) => (c.durationMinutes ? [c.durationMinutes] : []));
	return {
		minParty: Math.max(...courses.map((c) => c.minParty)),
		maxParty: Math.min(...courses.map((c) => c.maxParty)),
		durationMinutes: durations.length > 0 ? Math.max(...durations) : null,
		leadMinutes: Math.max(...courses.map((c) => c.leadMinutes)),
		availableFrom: null,
		availableUntil: null,
		servicePeriodIds: commonIds(courses.map((c) => c.servicePeriodIds)),
		seatTypeIds: commonIds(courses.map((c) => c.seatTypeIds)),
	};
}

export type PlacementQuery = {
	nowMs: number;
	channel: BookingChannel;
	partySize: number;
	seatTypeId?: string | null;
	courses?: readonly CourseOrder[];
	durationMinutes?: number | null;
	isPrivateHire?: boolean;
	/** 変更する予約（自分とはぶつからない） */
	exceptId?: string;
	/** 店の端末がすべて切れている間 */
	isStoreOffline?: boolean;
	/** 店から «空きました» と案内した客。受付の締切を見ない */
	ignoresLead?: boolean;
	isTableChosen?: boolean;
	keepsStart?: boolean;
	/**
	 * 満席のときに、確認すれば受けられる席の移動の案も探す（#2302）。スタッフが予約を登録する画面だけが指定する。
	 * 配席の確定前の日と、店の端末がすべて切れている間は、指定しても案を出さない
	 */
	proposesMoves?: boolean;
	/** スタッフが確認した席の移動。この移動だけを行う前提で判定する */
	confirmedMoves?: MoveProposal;
	limits?: SeatingLimits;
};

/** 配席の結果を、画面で確認してもらう形にする。まだ卓の無い予約のために取っておいた席の移動は、書くものが無いので除く */
export const proposedMovesOf = (
	state: LedgerState,
	moves: readonly SeatingMove[],
	virtualIds: ReadonlySet<string>,
): ProposedMove[] =>
	moves.flatMap(({ bookingId, from, to }) => {
		if (virtualIds.has(bookingId)) return [];
		const { startMs, partySize } = state.reservations[bookingId];
		return [{ reservationId: bookingId, startMs, partySize, from, to }];
	});

/** 席の移動の案を探す関数。1 日ぶんの空席を調べる間は、移せる予約を動かす配席を 1 つだけ作って使い回す */
function moveFinder(state: LedgerState, input: PlacementQuery): AvailabilityDay["proposeMoves"] {
	const isAllowed = input.proposesMoves && input.channel === "staff" && !input.isStoreOffline;
	if (!isAllowed || state.day?.state !== "frozen") return undefined;
	const exceptIds = input.exceptId ? new Set([input.exceptId]) : undefined;
	let movable: LedgerPlan | undefined;
	return (request: SeatingRequest) => {
		movable ??= buildPlan(state, { nowMs: input.nowMs, exceptIds, countsUnassigned: true, asksToMove: true });
		const placed = movable.plan.tryPlace(request, input.limits);
		if (!placed.ok) return null;
		const moves = proposedMovesOf(state, placed.moves, movable.virtualIds);
		return moves.length > 0 ? { tableIds: placed.tableIds, moves } : null;
	};
}

type Prepared = {
	rules: AvailabilityRules;
	query: AvailabilityQuery;
	day: AvailabilityDay;
	virtualIds: ReadonlySet<string>;
	/** コースごとの規則（締切・数・曜日）。全部を満たさないと受けられない */
	courses: readonly { course: LedgerCourse; quantity: number }[];
};

function prepare(state: LedgerState, input: PlacementQuery): Prepared {
	const exceptIds = input.exceptId ? new Set([input.exceptId]) : undefined;
	const { confirmedMoves: confirmed } = input;
	const { plan, virtualIds } = buildPlan(state, {
		nowMs: input.nowMs,
		exceptIds,
		countsUnassigned: true,
		confirmedMoves: confirmed?.moves,
	});
	const courses = (input.courses ?? []).flatMap((order) => {
		const course = state.courses[order.courseId];
		return course ? [{ course, quantity: order.quantity }] : [];
	});
	// 店の人が «ネットに出さない» と決めた卓は、店の外の入口には売らない
	const tables = activeTables(state);
	const isWebOnly = input.channel !== "staff" && tables.some((table) => !table.isWebSellable);
	const hires = Object.values(state.reservations).filter(
		(r) => r.isPrivateHire && isOccupying(r.status) && r.id !== input.exceptId,
	);
	const only = courses.length === 1 ? courses[0] : null;
	return {
		rules: rulesOf(state, input),
		query: {
			serviceDate: state.serviceDate,
			today: serviceDateOf(state, input.nowMs),
			nowMs: input.nowMs,
			channel: input.channel,
			partySize: input.partySize,
			seatTypeId: input.seatTypeId ?? null,
			course: only ? only.course : mergeCourses(courses.map((c) => c.course)),
			courseQuantity: only?.quantity,
			isPrivateHire: input.isPrivateHire,
			durationMinutes: input.durationMinutes,
			allowedTableIds: confirmed
				? new Set(confirmed.tableIds)
				: isWebOnly
					? new Set(tables.filter((table) => table.isWebSellable).map((table) => table.id))
					: undefined,
			isTableChosen: input.isTableChosen,
			keepsStart: input.keepsStart,
		},
		day: {
			overrides: state.overrides,
			isHoliday: state.isHoliday,
			arrivals: Object.values(state.reservations).filter(
				(r) => r.id !== input.exceptId && (isOccupying(r.status) || r.status === "left"),
			),
			occupancy: coversAt(state, input.exceptId),
			privateHires: hires.map((r) => occupiedRange(state, r)),
			courseSoldCount: only ? soldCount(state, only.course.id, input.exceptId) : undefined,
			plan,
			proposeMoves: moveFinder(state, input),
		},
		virtualIds,
		courses: courses.length > 1 ? courses : [],
	};
}

/** 混ざったコースのうち、1 つずつの規則に反するもの */
function rejectMixedCourse(state: LedgerState, p: Prepared, exceptId?: string) {
	for (const { course, quantity } of p.courses) {
		const reason = rejectCourseRule(p, course, quantity, soldCount(state, course.id, exceptId));
		if (reason) return reason;
	}
	return null;
}
function rejectCourseRule(p: Prepared, course: LedgerCourse, quantity: number, sold: number) {
	return rejectCourse(p.rules, { ...p.query, course, courseQuantity: quantity }, { ...p.day, courseSoldCount: sold });
}

/**
 * コースの一覧に示す、選べない理由。空席は見ない（席の有無は slotsOf が答える）。
 * @param input.minute 選んだ時刻（その日の 0 時からの分）。省くと、日と人数だけで判定する
 * @param input.exceptId 数えない予約（お客様が今、席を押さえている予約）
 */
export function courseProblemOf(
	state: LedgerState,
	course: LedgerCourse,
	input: { nowMs: number; partySize: number; seatTypeId?: string | null; minute?: number; exceptId?: string },
): CourseProblem | null {
	const { nowMs, partySize, seatTypeId = null, minute, exceptId } = input;
	const rules = rulesOf(state, { nowMs });
	const onDay = courseProblemOn(
		rules,
		{
			serviceDate: state.serviceDate,
			nowMs,
			partySize,
			seatTypeId,
			course,
			courseQuantity: course.priceUnit === "person" ? partySize : 1,
		},
		{ isHoliday: state.isHoliday, courseSoldCount: soldCount(state, course.id, exceptId) },
	);
	if (onDay || minute === undefined) return onDay;
	const periods = periodsFor(rules.periods, state.serviceDate, state.overrides, {
		isHoliday: state.isHoliday,
		rule: rules.holidayRule,
	});
	if (!courseCoversPeriod(course, periodAt(periods, minute)?.id ?? null)) return { kind: "service_period" };
	const untilMs = toInstant(state.serviceDate, minute, state.timeZone).getTime() - course.leadMinutes * MINUTE;
	return nowMs > untilMs ? { kind: "cutoff", untilMs } : null;
}

export type LedgerJudgement = StartJudgement & {
	/** 席だけ取ってあった予約（まだ卓割りが無い）。moves から除く */
	virtualIds: ReadonlySet<string>;
};

/** その時刻に入るか。decide が書き込む直前に使い、画面は «ここに置けるか» の下見に使う */
export function judgePlacement(state: LedgerState, startMs: number, input: PlacementQuery): LedgerJudgement {
	const p = prepare(state, input);
	const judged = judgeStart(p.rules, p.query, p.day, minuteOf(state, startMs), input.limits);
	const mixed = rejectMixedCourse(state, p, input.exceptId);
	const isStaff = input.channel === "staff";
	const result =
		mixed && (judged.isAvailable || judged.canOverride)
			? { ...judged, isAvailable: false, reason: mixed, canOverride: isStaff }
			: judged;
	return { ...result, virtualIds: p.virtualIds };
}

/** その日の «何時なら入るか»。客の予約ページ・AI・電話の画面・断るときの代案がこれを呼ぶ */
export function slotsOf(state: LedgerState, input: PlacementQuery): AvailabilityResult {
	const p = prepare(state, input);
	const mixed = rejectMixedCourse(state, p, input.exceptId);
	if (mixed && input.channel !== "staff") return { slots: [], dayReason: mixed };
	return findSlots(p.rules, p.query, p.day, input.limits);
}

export type TableConflicts = {
	/** 時間が重なる予約 */
	reservationIds: string[];
	/** 重ならないが、片付けの時間が足りない予約 */
	turnoverIds: string[];
	blockIds: string[];
};

/** その卓をその時間に使うと、だれとぶつかるか */
export function conflictsAt(
	state: LedgerState,
	tableIds: readonly string[],
	range: Range,
	partySize: number,
	exceptIds: ReadonlySet<string>,
): TableConflicts {
	const wanted = new Set(tableIds);
	const gap = state.settings.turnoverMinutes * MINUTE;
	const near = { startMs: range.startMs - gap, endMs: range.endMs + gap };
	const hard = new Set<string>();
	const soft = new Set<string>();
	const shared = new Map<string, (Range & { id: string; partySize: number })[]>();
	for (const [id, seats] of Object.entries(state.seats)) {
		const r = state.reservations[id];
		if (!r || exceptIds.has(id) || !isOccupying(r.status)) continue;
		for (const seat of seats) {
			if (!wanted.has(seat.tableId) || !overlapsRange(seat, near)) continue;
			if (state.tables[seat.tableId]?.isShared) {
				const list = shared.get(seat.tableId) ?? [];
				list.push({ id, partySize: r.partySize, startMs: seat.startMs, endMs: seat.endMs });
				shared.set(seat.tableId, list);
			} else if (overlapsRange(seat, range)) hard.add(id);
			else soft.add(id);
		}
	}
	for (const [tableId, seats] of shared) {
		const inside = seats.filter((seat) => overlapsRange(seat, range));
		const points = [range.startMs, ...inside.map((seat) => seat.startMs).filter((ms) => ms > range.startMs)];
		const peak = Math.max(
			...points.map((at) =>
				inside.reduce((sum, seat) => (seat.startMs <= at && at < seat.endMs ? sum + seat.partySize : sum), 0),
			),
		);
		if (peak + partySize > state.tables[tableId].maxParty) for (const seat of inside) hard.add(seat.id);
	}
	return {
		reservationIds: [...hard].sort(compare),
		turnoverIds: [...soft].filter((id) => !hard.has(id)).sort(compare),
		blockIds: Object.values(state.blocks)
			.filter((block) => (block.tableId === null || wanted.has(block.tableId)) && overlapsRange(block, range))
			.map((block) => block.id)
			.sort(compare),
	};
}

/** 選んだ卓の組が «つなげて使う組» として登録されているか */
export function findGroup(state: LedgerState, tableIds: readonly string[]) {
	const key = [...tableIds].sort(compare).join("|");
	return state.groups.find((group) => [...group.tableIds].sort(compare).join("|") === key) ?? null;
}

export type SeatingChange = {
	reservationId: string;
	kind: "added" | "moved" | "retimed" | "resized" | "removed" | "unassigned";
	from: { tableIds: readonly string[]; startMs: number; partySize: number } | null;
	to: { tableIds: readonly string[]; startMs: number; partySize: number } | null;
};

/** 前に確かめたときから変わったところだけを並べる（締めの画面で全部を見直さなくてよいように） */
export function diffSinceReview(state: LedgerState): SeatingChange[] {
	const reviewed = state.day?.reviewedSnapshot ?? {};
	const current = snapshotOf(state);
	const changes: SeatingChange[] = [];
	for (const [id, to] of Object.entries(current)) {
		const from = reviewed[id] ?? null;
		if (!from) changes.push({ reservationId: id, kind: "added", from, to });
		else if (to.tableIds.length === 0 && from.tableIds.length > 0) {
			changes.push({ reservationId: id, kind: "unassigned", from, to });
		} else if (from.tableIds.join("|") !== to.tableIds.join("|")) {
			changes.push({ reservationId: id, kind: "moved", from, to });
		} else if (from.startMs !== to.startMs) changes.push({ reservationId: id, kind: "retimed", from, to });
		else if (from.partySize !== to.partySize) changes.push({ reservationId: id, kind: "resized", from, to });
	}
	for (const [id, from] of Object.entries(reviewed)) {
		// 食べ終えて帰った組は «変わった» ではない。数えると、営業中は確かめる物が増え続ける
		if (!current[id] && state.reservations[id]?.status !== "left")
			changes.push({ reservationId: id, kind: "removed", from, to: null });
	}
	return changes.sort((a, b) => (a.to ?? a.from!).startMs - (b.to ?? b.from!).startMs);
}
export function snapshotOf(state: LedgerState) {
	const rows: Record<string, { tableIds: readonly string[]; startMs: number; partySize: number }> = {};
	for (const r of reservationsOfDay(state)) {
		if (!isOccupying(r.status)) continue;
		rows[r.id] = {
			tableIds: [...tableIdsOf(state, r.id)].sort(compare),
			startMs: r.startMs,
			partySize: r.partySize,
		};
	}
	return rows;
}

/** 1 日の締めの集計 */
export function summarizeDay(state: LedgerState): DayReport {
	const report = { groups: 0, covers: 0, walkIns: 0, noShows: 0, cancelled: 0, salesAmount: 0, billedGroups: 0 };
	const bySource: Partial<Record<ReservationSource, { groups: number; covers: number }>> = {};
	for (const r of reservationsOfDay(state)) {
		if (r.status === "no_show") report.noShows++;
		if (r.status === "cancelled") report.cancelled++;
		if (r.status !== "seated" && r.status !== "paid" && r.status !== "left") continue;
		report.groups++;
		report.covers += r.partySize;
		if (r.source === "walk_in" || r.source === "pos") report.walkIns++;
		if (r.billAmount !== null) {
			report.salesAmount += r.billAmount;
			report.billedGroups++;
		}
		const source = (bySource[r.source] ??= { groups: 0, covers: 0 });
		source.groups++;
		source.covers += r.partySize;
	}
	return { ...report, bySource };
}

/** 空いた時間に入れそうな «待っている人»。先に並んだ順 */
export function waitlistMatches(
	state: LedgerState,
	freed: Range & { maxParty: number; minParty: number; seatTypeIds: readonly string[] },
): WaitlistEntry[] {
	return Object.values(state.waitlist)
		.filter(
			(entry) =>
				entry.status === "waiting" &&
				entry.kind === "cancellation" &&
				freed.minParty <= entry.partySize &&
				entry.partySize <= freed.maxParty &&
				(entry.seatTypeId === null || freed.seatTypeIds.includes(entry.seatTypeId)) &&
				(entry.desiredFromMs === null || entry.desiredFromMs < freed.endMs) &&
				(entry.desiredToMs === null || freed.startMs <= entry.desiredToMs),
		)
		.sort((a, b) => a.createdMs - b.createdMs || compare(a.id, b.id));
}

/** 予約の時刻を過ぎても来ていない組 */
export function lateReservations(state: LedgerState, nowMs: number): Reservation[] {
	return reservationsOfDay(state).filter(
		(r) =>
			r.status === "confirmed" &&
			r.arrivedMs === null &&
			r.startMs + ((r.lateMinutes ?? 0) + state.settings.lateAlertMinutes) * MINUTE <= nowMs,
	);
}
