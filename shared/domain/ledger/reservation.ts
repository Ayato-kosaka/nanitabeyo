/**
 * #2194 予約への操作（作成・変更・状態・印・延長・飛び込み）。
 */
import {
	OCCUPYING_STATUSES,
	RESERVATION_TRANSITIONS,
	isOccupying,
	rejectAction,
	type ReservationAction,
} from "../reservationStatus";
import type {
	CourseOrder,
	ReservationChanges,
	ReservationCreate,
	ReservationDetails,
	ReservationExtend,
	ReservationField,
	ReservationMark,
	ReservationStatusCommand,
	ReservationUpdate,
	WalkInSeat,
} from "./commands";
import { isSame, type Draft } from "./draft";
import {
	isFree,
	placeAuto,
	placeOn,
	reportUnplaced,
	settleConflicts,
	type Placement,
	type PlaceRequest,
} from "./placement";
import { reject } from "./reasons";
import {
	conflictsAt,
	isFromMedia,
	occupiedRange,
	seatsOf,
	serviceDateOf,
	tableIdsOf,
	waitlistMatches,
	judgePlacement,
} from "./select";
import type { CourseLine, LedgerEventKind, LedgerState, Reservation, ReservationPaymentStatus } from "./types";
import { CALLBACK } from "./settled";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const DETAIL_FIELDS = [
	"guestId",
	"guestName",
	"guestPhoneE164",
	"guestEmail",
	"guestLanguage",
	"guestRequest",
	"allergies",
	"occasion",
	"staffNote",
	"tags",
	"answers",
	"lateMinutes",
	"takenByStaffId",
	"billAmount",
] as const satisfies readonly (keyof ReservationDetails)[];
/** 客が自分で変えてよい項目 */
const GUEST_FIELDS: ReadonlySet<ReservationField> = new Set([
	"guestName",
	"guestPhoneE164",
	"guestEmail",
	"guestLanguage",
	"guestRequest",
	"allergies",
	"occasion",
	"answers",
	"lateMinutes",
	"startMs",
	"partySize",
	"childCount",
	"seatTypeId",
	"courses",
]);
/** 客が締切のあとでも伝えられる項目（遅れる・アレルギーは、当日こそ要る） */
const LATE_GUEST_FIELDS: ReadonlySet<ReservationField> = new Set([
	"guestRequest",
	"allergies",
	"occasion",
	"answers",
	"lateMinutes",
	"guestLanguage",
]);

const isCount = (value: unknown, min: number, max: number) =>
	Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
function check(isValid: boolean, field: string): void {
	if (!isValid) reject("invalid_input", { field });
}
function checkParty(partySize: number, childCount: number): void {
	check(isCount(partySize, 1, 1000), "partySize");
	check(isCount(childCount, 0, partySize), "childCount");
}
function checkDetails(details: Partial<ReservationDetails>): void {
	const { lateMinutes, billAmount } = details;
	check(lateMinutes === undefined || lateMinutes === null || isCount(lateMinutes, 1, 480), "lateMinutes");
	check(
		billAmount === undefined || billAmount === null || isCount(billAmount, 0, Number.MAX_SAFE_INTEGER),
		"billAmount",
	);
}

export function checkDay(draft: Draft, startMs: number): void {
	check(Number.isFinite(startMs), "startMs");
	const actual = serviceDateOf(draft.state, startMs);
	if (actual !== draft.state.serviceDate) {
		reject("wrong_service_date", { expected: actual, actual: draft.state.serviceDate });
	}
}
export function checkOwnDay(draft: Draft, r: Reservation): void {
	if (r.serviceDate !== draft.state.serviceDate) {
		reject("wrong_service_date", { expected: r.serviceDate, actual: draft.state.serviceDate });
	}
}
/** 1 日を閉じたあとの席の変更は、分かったうえでだけ */
export function checkDayOpen(draft: Draft, override: string | null): void {
	if (draft.state.day?.state !== "closed" || draft.isBinding) return;
	if (!draft.isStaff || !override) reject("day_state", { state: "closed" }, draft.isStaff);
	draft.warn("day_state", { state: "closed" });
}

/** 注文を行にする。前からあるコースは «受けたときの名前と値段» のまま */
function courseLinesOf(
	state: LedgerState,
	orders: readonly CourseOrder[],
	current: readonly CourseLine[],
): CourseLine[] {
	const seen = new Set<string>();
	return orders.map((order) => {
		check(isCount(order.quantity, 1, 1000) && !seen.has(order.courseId), "courses");
		seen.add(order.courseId);
		const kept = current.find((line) => line.courseId === order.courseId);
		if (kept) return { ...kept, quantity: order.quantity, note: order.note === undefined ? kept.note : order.note };
		const course = state.courses[order.courseId];
		if (!course || !course.isActive) return reject("not_found", { entity: "course", id: order.courseId });
		return {
			courseId: course.id,
			name: course.name,
			quantity: order.quantity,
			unitAmount: course.priceAmount,
			currency: course.priceCurrency,
			note: order.note ?? null,
		};
	});
}
export const ordersOf = (lines: readonly CourseLine[]): CourseOrder[] =>
	lines.flatMap((line) =>
		line.courseId ? [{ courseId: line.courseId, quantity: line.quantity, note: line.note }] : [],
	);

/** 同じ電話番号の予約が同じ日にもうある */
function reportDuplicate(draft: Draft, r: Reservation): void {
	if (!r.guestPhoneE164) return;
	const reservationIds = Object.values(draft.state.reservations)
		.filter(
			(other) =>
				other.id !== r.id &&
				other.guestPhoneE164 === r.guestPhoneE164 &&
				other.serviceDate === r.serviceDate &&
				(other.status === "requested" || other.status === "confirmed"),
		)
		.map((other) => other.id);
	if (reservationIds.length === 0) return;
	if (draft.isStaff && !draft.isBinding) draft.warn("duplicate_guest", { reservationIds });
	else draft.notify("duplicate", r.id, { code: "same_phone", reservationIds });
}

const EMPTY_DETAILS: ReservationDetails = {
	guestId: null,
	guestName: null,
	guestPhoneE164: null,
	guestEmail: null,
	guestLanguage: "ja",
	guestRequest: null,
	allergies: [],
	occasion: null,
	staffNote: null,
	tags: [],
	answers: {},
	lateMinutes: null,
	takenByStaffId: null,
	billAmount: null,
};

function newReservation(
	draft: Draft,
	input: Pick<Reservation, "id" | "code" | "partySize" | "source" | "startMs"> & Partial<Reservation>,
): Reservation {
	const { ctx, state } = draft;
	return {
		...EMPTY_DETAILS,
		status: "confirmed",
		childCount: 0,
		endMs: input.startMs + MINUTE,
		serviceDate: state.serviceDate,
		servicePeriodId: null,
		sourceMedia: null,
		sourceDishMediaId: null,
		externalId: null,
		entryLinkId: null,
		referredFromStoreId: null,
		riskFlags: [],
		isPrivateHire: false,
		seatTypeId: null,
		lockKind: "none",
		lockReason: null,
		isUnassigned: false,
		holdExpiresMs: null,
		requestExpiresMs: null,
		overrideReason: null,
		guestConfirmedMs: null,
		arrivedMs: null,
		seatedMs: null,
		paidMs: null,
		leftMs: null,
		confirmedMs: null,
		cancelledMs: null,
		cancelledBy: null,
		cancelReason: null,
		billCurrency: "JPY",
		paymentStatus: "none",
		isDisputed: false,
		createdByKind: ctx.actor.kind,
		createdById: ctx.actor.id,
		createdMs: ctx.nowMs,
		updatedMs: ctx.nowMs,
		lockNo: 0,
		...input,
	};
}

/** 店の外の入口から来た操作が、店だけの項目に触れていないか */
function checkGuestCreate(draft: Draft, command: ReservationCreate): void {
	if (draft.ctx.channel === "staff" || draft.ctx.channel === "media") return;
	const storeOnly: [string, unknown][] = [
		["tableIds", command.tableIds?.length],
		["override", command.override],
		["durationMinutes", command.durationMinutes],
		["isPrivateHire", command.isPrivateHire],
		["staffNote", command.details?.staffNote],
		["tags", command.details?.tags?.length],
		["billAmount", command.details?.billAmount],
	];
	for (const [field, value] of storeOnly) check(!value, field);
}

export type CreateOptions = { ignoresLead?: boolean };

export function createReservation(draft: Draft, command: ReservationCreate, options: CreateOptions = {}): void {
	const { ctx, state } = draft;
	if (state.reservations[command.id]) reject("already_exists", { entity: "reservation", id: command.id });
	const details = { ...EMPTY_DETAILS, ...command.details };
	const childCount = command.childCount ?? 0;
	checkParty(command.partySize, childCount);
	checkDetails(details);
	checkGuestCreate(draft, command);
	// 確認した席の移動は、卓を自動で決める予約だけに付く。仮押さえは、押さえた後に席を戻せないので移さない
	const isPlain = !command.hold && !command.isPrivateHire && !command.tableIds?.length;
	check(!command.confirmedMoves || (isPlain && draft.canConfirm), "confirmedMoves");
	checkDay(draft, command.startMs);
	checkDayOpen(draft, command.override ?? null);
	if (command.seatTypeId && !state.seatTypes.some((seatType) => seatType.id === command.seatTypeId)) {
		reject("not_found", { entity: "seat_type", id: command.seatTypeId });
	}
	const courseLines = courseLinesOf(state, command.courses ?? [], []);
	const isGuest = ctx.channel === "web" || ctx.channel === "ai";
	const needsReply = isGuest && state.settings.webConfirmMode === "request";
	const status = command.hold ? "hold" : needsReply ? "requested" : "confirmed";
	const request: PlaceRequest = {
		id: command.id,
		startMs: command.startMs,
		partySize: command.partySize,
		seatTypeId: command.seatTypeId ?? null,
		courses: command.courses ?? [],
		durationMinutes: command.durationMinutes ?? null,
		isPrivateHire: command.isPrivateHire ?? false,
		override: command.override ?? null,
		ignoresLead: options.ignoresLead,
		acceptsShortStay: command.acceptsShortStay,
		asksToMove: !command.hold && draft.canConfirm,
		confirmedMoves: command.confirmedMoves,
	};
	const isChosen = !!command.tableIds && command.tableIds.length > 0;
	// 貸切は店じゅうの卓を使うので、1 卓だけを選ぶことはない
	const placement =
		isChosen && !request.isPrivateHire
			? placeOn(draft, request, { tableIds: command.tableIds!, onConflict: command.onConflict ?? "reject" })
			: placeAuto(draft, request);
	const isLocked = isChosen && command.lockTable !== false;
	draft.insert(
		"reservations",
		newReservation(draft, {
			...details,
			id: command.id,
			code: command.code,
			source: command.source,
			partySize: command.partySize,
			childCount,
			startMs: command.startMs,
			endMs: placement.endMs,
			servicePeriodId: placement.servicePeriodId,
			status,
			confirmedMs: status === "confirmed" ? draft.occurredMs : null,
			seatTypeId: request.seatTypeId,
			isPrivateHire: request.isPrivateHire,
			lockKind: isLocked ? "table" : "none",
			lockReason: isLocked ? "requested" : null,
			holdExpiresMs: command.hold ? holdExpiry(draft, ctx.nowMs) : null,
			requestExpiresMs: status === "requested" ? requestExpiry(draft, command.startMs) : null,
			overrideReason: request.override && draft.warnings.length > 0 ? request.override : null,
			sourceMedia: command.sourceMedia ?? null,
			externalId: command.externalId ?? null,
			sourceDishMediaId: command.sourceDishMediaId ?? null,
			entryLinkId: command.entryLinkId ?? null,
			referredFromStoreId: command.referredFromStoreId ?? null,
		}),
	);
	draft.setSeats(command.id, placement.tableIds, undefined, placement.allowOverlap);
	draft.setCourseLines(command.id, courseLines);
	reportUnplaced(draft, command.id, placement);
	if (!command.hold) announce(draft, command.id);
	// #2368 席が決まっても、お客様に電話した記録が付くまで残す（閉じる条件は settled.ts）。
	// 切断中の端末と接続後の API では、席の結果によって先に作る知らせの数が違う。切断中に «連絡済み» にした記録が
	// 別の知らせに付かないように、ID は予約の ID と同じにする
	if (command.needsCallback) draft.notify("delivery_failed", command.id, { code: CALLBACK }, command.id);
}

/** 客が氏名と連絡先を入れ終えるまでの長さ。店が短く決めていても、これより短くはしない */
export const GUEST_HOLD_MINUTES = 10;
/** 客が日時や人数を選び直すたびに押さえを延ばす。ずっと押さえ続けられないように、作ってからの上限を置く */
export const GUEST_HOLD_MAX_MINUTES = 30;
function holdExpiry(draft: Draft, createdMs: number): number {
	const { ctx, state } = draft;
	const minutes = draft.isStaff ? state.settings.holdMinutes : Math.max(state.settings.holdMinutes, GUEST_HOLD_MINUTES);
	const limitMs = createdMs + Math.max(state.settings.holdMinutes, GUEST_HOLD_MAX_MINUTES) * MINUTE;
	return Math.min(ctx.nowMs + minutes * MINUTE, limitMs);
}

const requestExpiry = (draft: Draft, startMs: number) =>
	Math.min(draft.ctx.nowMs + draft.state.settings.requestExpireHours * HOUR, startMs);

/** 店の外から入った予約を受信箱へ。仮押さえは、入力が終わるまで知らせない */
function announce(draft: Draft, id: string): void {
	const r = draft.reservation(id);
	if (r.status === "requested") draft.notify("request", id, { code: "needs_reply", expiresMs: r.requestExpiresMs });
	else if (draft.ctx.channel !== "staff") draft.notify("new", id, { code: "booked", source: r.source });
	if (r.riskFlags.length > 0) draft.notify("risk", id, { code: "flagged", flags: r.riskFlags });
	reportDuplicate(draft, r);
}

/**
 * 店が «空きました» と押さえておいた席を、客が受けた。
 * 店の返事はもう済んでいるので、«返事してから受ける» 店でも、ここで決まりにする
 */
export function acceptOffer(draft: Draft, id: string): void {
	const r = draft.reservation(id);
	if (r.status !== "hold") reject("waitlist_closed", { status: "expired" });
	draft.mark("reservation", id, "confirmed");
	draft.update("reservations", id, { status: "confirmed", confirmedMs: draft.occurredMs, holdExpiresMs: null });
	announce(draft, id);
}

export function seatWalkIn(draft: Draft, command: WalkInSeat): void {
	const { state } = draft;
	if (state.reservations[command.id]) reject("already_exists", { entity: "reservation", id: command.id });
	const details = { ...EMPTY_DETAILS, ...command.details };
	const childCount = command.childCount ?? 0;
	checkParty(command.partySize, childCount);
	checkDetails(details);
	const startMs = Math.floor(draft.occurredMs / MINUTE) * MINUTE;
	checkDay(draft, startMs);
	const entry = command.waitlistId ? state.waitlist[command.waitlistId] : null;
	if (command.waitlistId) {
		if (!entry) reject("not_found", { entity: "waitlist", id: command.waitlistId });
		if (entry!.status !== "waiting" && entry!.status !== "notified") {
			reject("waitlist_closed", { status: entry!.status });
		}
	}
	const request: PlaceRequest = {
		id: command.id,
		startMs,
		partySize: command.partySize,
		seatTypeId: command.seatTypeId ?? null,
		courses: [],
		durationMinutes: command.durationMinutes ?? null,
		isPrivateHire: false,
		override: command.override ?? null,
		// もう目の前にいる。営業時間や同じ時刻の上限は、断る理由ではなく知らせること
		isLenient: true,
		isSeated: true,
	};
	const isChosen = !!command.tableIds && command.tableIds.length > 0;
	let placement = isChosen
		? placeOn(draft, request, {
				tableIds: command.tableIds!,
				onConflict: command.onConflict ?? (draft.ctx.isReplay ? "force" : "reject"),
			})
		: placeAuto(draft, request);
	if (placement.endMs <= startMs) placement = { ...placement, endMs: startMs + MINUTE };
	draft.insert(
		"reservations",
		newReservation(draft, {
			...details,
			id: command.id,
			code: command.code,
			source: draft.ctx.actor.kind === "pos" ? "pos" : "walk_in",
			partySize: command.partySize,
			childCount,
			startMs,
			endMs: placement.endMs,
			servicePeriodId: placement.servicePeriodId,
			seatTypeId: request.seatTypeId,
			status: "seated",
			confirmedMs: draft.occurredMs,
			arrivedMs: draft.occurredMs,
			seatedMs: draft.occurredMs,
			overrideReason: request.override && draft.warnings.length > 0 ? request.override : null,
		}),
	);
	draft.mark("reservation", command.id, "seated");
	draft.setSeats(command.id, placement.tableIds, undefined, placement.allowOverlap);
	reportUnplaced(draft, command.id, placement);
	if (entry) {
		draft.mark("waitlist", entry.id, "seated");
		draft.update("waitlist", entry.id, { status: "seated", reservationId: command.id });
	}
}

/** 席の取り直しが要らない項目だけを変える */
export function applyDetails(draft: Draft, r: Reservation, changes: ReservationChanges): void {
	const set: Partial<Reservation> = {};
	for (const field of DETAIL_FIELDS) {
		if (changes[field] !== undefined) (set as Record<string, unknown>)[field] = changes[field];
	}
	checkDetails(set as Partial<ReservationDetails>);
	draft.update("reservations", r.id, set);
}

export type ScheduleOptions = {
	override: string | null;
	acceptsShortStay?: boolean;
	/** 店の人が卓を選んだとき */
	tableIds?: readonly string[];
	onConflict?: ReservationExtend["onConflict"];
};

/**
 * 日時・人数・コースの変更。席を取り直す。
 * いまの卓で足りるなら動かさない。固定した卓に入らなくなるときは、勝手に移さず店の人に聞く。
 */
export function reschedule(draft: Draft, id: string, changes: ReservationChanges, options: ScheduleOptions): void {
	const r = draft.reservation(id);
	const { state, ctx } = draft;
	if (!isOccupying(r.status)) reject("not_editable", { status: r.status, field: null });
	const lines = state.courseLines[id] ?? [];
	const startMs = changes.startMs ?? r.startMs;
	const partySize = changes.partySize ?? r.partySize;
	const childCount = changes.childCount ?? Math.min(r.childCount, partySize);
	const seatTypeId = changes.seatTypeId === undefined ? r.seatTypeId : changes.seatTypeId;
	const isPrivateHire = changes.isPrivateHire ?? r.isPrivateHire;
	const courseLines = changes.courses ? courseLinesOf(state, changes.courses, lines) : lines;
	checkParty(partySize, childCount);
	checkDay(draft, startMs);
	checkDayOpen(draft, options.override);
	if (seatTypeId && !state.seatTypes.some((seatType) => seatType.id === seatTypeId)) {
		reject("not_found", { entity: "seat_type", id: seatTypeId });
	}
	const isSeated = r.status === "seated" || r.status === "paid";
	if (isSeated && startMs !== r.startMs) reject("not_editable", { status: r.status, field: "startMs" });
	// 提携サイトが原本を持つ予約。店だけで変えると、サイトと台帳で内容が食い違う
	const isMediaField = startMs !== r.startMs || partySize !== r.partySize || !isSame(courseLines, lines);
	if (isFromMedia(r) && isMediaField && ctx.channel !== "media") {
		if (!draft.isStaff || !options.override) reject("media_owned", {}, draft.isStaff);
		draft.warn("media_owned", {});
	}

	// 客が選び直している仮押さえは、選んだ時刻ごとに長さを決め直す（前の時刻だけ短かったことを引きずらない）
	const isBeingChosen = r.status === "hold" && !draft.isStaff;
	const durationMinutes = isBeingChosen ? null : durationAfter(draft, r, changes, { partySize, startMs, courseLines });
	const isSmaller =
		startMs === r.startMs &&
		partySize <= r.partySize &&
		durationMinutes !== null &&
		startMs + durationMinutes * MINUTE <= r.endMs &&
		isSame(courseLines, lines) &&
		seatTypeId === r.seatTypeId &&
		isPrivateHire === r.isPrivateHire &&
		!options.tableIds;
	const currentTables = tableIdsOf(state, id);
	const request: PlaceRequest = {
		id,
		startMs,
		partySize,
		seatTypeId,
		courses: ordersOf(courseLines),
		durationMinutes,
		isPrivateHire,
		override: options.override,
		acceptsShortStay: options.acceptsShortStay,
		keepsStart: startMs === r.startMs,
		preferTableIds: isPrivateHire === r.isPrivateHire ? currentTables : undefined,
	};
	const next = {
		startMs,
		partySize,
		childCount,
		seatTypeId,
		isPrivateHire,
		serviceDate: state.serviceDate,
	};
	let placement: Placement;
	if (isSmaller && currentTables.length > 0) {
		// 減らすだけなら、席の取り直しも規則の見直しも要らない
		placement = {
			endMs: startMs + durationMinutes! * MINUTE,
			servicePeriodId: r.servicePeriodId,
			tableIds: currentTables,
			allowOverlap: seatsOf(state, id)[0].allowOverlap,
			unplaced: null,
		};
	} else if (options.tableIds) {
		placement = placeOn(draft, request, { tableIds: options.tableIds, onConflict: options.onConflict ?? "reject" });
	} else if (isSeated) {
		// 座っている客は動かさない。入りきらないことだけ知らせる
		const range = { startMs: occupiedRange(state, r).startMs, endMs: startMs + (durationMinutes ?? 0) * MINUTE };
		const endMs = durationMinutes === null ? r.endMs : range.endMs;
		placement =
			currentTables.length > 0
				? placeOn(
						draft,
						{ ...request, isLenient: true },
						{
							tableIds: currentTables,
							onConflict: options.onConflict ?? "force",
							range: { startMs: range.startMs, endMs },
							skipsRules: true,
						},
					)
				: { endMs, servicePeriodId: r.servicePeriodId, tableIds: [], allowOverlap: false, unplaced: null };
		placement = { ...placement, endMs, servicePeriodId: r.servicePeriodId };
	} else if (r.lockKind === "table" && currentTables.length > 0 && draft.isStaff && !draft.isBinding) {
		placement = placeOn(draft, request, { tableIds: currentTables, onConflict: options.onConflict ?? "reject" });
	} else {
		placement = placeAuto(draft, request);
	}

	const range = isSeated ? { startMs: occupiedRange(state, r).startMs, endMs: placement.endMs } : undefined;
	draft.update("reservations", id, {
		...next,
		endMs: placement.endMs,
		servicePeriodId: placement.servicePeriodId,
		overrideReason: options.override && draft.warnings.length > 0 ? options.override : r.overrideReason,
		// 日時が変わったら «行きます» の返事は取り直す
		guestConfirmedMs: startMs === r.startMs ? r.guestConfirmedMs : null,
	});
	draft.setSeats(id, placement.tableIds, range ?? { startMs, endMs: placement.endMs }, placement.allowOverlap);
	if (!isSame(courseLines, lines)) draft.setCourseLines(id, courseLines);
	// 卓の固定は、店が決めた卓に居る間だけ意味がある
	const isMoved = placement.tableIds.join("|") !== currentTables.join("|");
	if (r.lockKind === "table" && isMoved && !options.tableIds) {
		draft.update("reservations", id, { lockKind: "none", lockReason: null });
	}
	reportUnplaced(draft, id, placement);
}

/**
 * 変更後の滞在の長さ。null なら規則から決め直す。
 * 店の人が長さを変えてあった予約は、人数やコースを変えてもその長さを残す
 */
function durationAfter(
	draft: Draft,
	r: Reservation,
	changes: ReservationChanges,
	next: { partySize: number; startMs: number; courseLines: readonly CourseLine[] },
): number | null {
	if (changes.durationMinutes !== undefined) {
		check(isCount(changes.durationMinutes, 1, 1440), "durationMinutes");
		return changes.durationMinutes;
	}
	const current = Math.round((r.endMs - r.startMs) / MINUTE);
	const lines = draft.state.courseLines[r.id] ?? [];
	if (next.partySize === r.partySize && isSame(next.courseLines, lines)) return current;
	const { ctx } = draft;
	const byRule = judgePlacement(draft.state, r.startMs, {
		nowMs: ctx.nowMs,
		channel: "staff",
		partySize: r.partySize,
		courses: ordersOf(lines),
		exceptId: r.id,
		isTableChosen: true,
		keepsStart: true,
	});
	return Math.round((byRule.endMs - r.startMs) / MINUTE) === current ? null : current;
}

export function updateReservation(draft: Draft, command: ReservationUpdate): void {
	const r = draft.reservation(command.id);
	const { ctx, state } = draft;
	const fields = (Object.keys(command.changes) as ReservationField[]).filter(
		(field) => command.changes[field] !== undefined,
	);
	if (r.status === "deleted") reject("not_editable", { status: r.status, field: null });
	const isGuest = ctx.channel === "web" || ctx.channel === "ai";
	if (isGuest) {
		if (r.status !== "hold" && r.status !== "requested" && r.status !== "confirmed") {
			reject("not_editable", { status: r.status, field: null });
		}
		for (const field of fields) if (!GUEST_FIELDS.has(field)) reject("not_editable", { status: r.status, field });
		const deadlineMs = r.startMs - state.settings.webChangeDeadlineMinutes * MINUTE;
		const isLate = ctx.nowMs > deadlineMs && r.status !== "hold";
		if (isLate && fields.some((field) => !LATE_GUEST_FIELDS.has(field))) {
			reject("change_deadline_passed", { deadlineMs });
		}
	}
	const before = draft.state;
	applyDetails(draft, r, command.changes);
	const { startMs, durationMinutes, partySize, childCount, seatTypeId, isPrivateHire, courses } = command.changes;
	const schedule = { startMs, durationMinutes, partySize, childCount, seatTypeId, isPrivateHire, courses };
	if (Object.values(schedule).some((value) => value !== undefined)) {
		const { acceptsShortStay } = command;
		reschedule(draft, r.id, schedule, { override: command.override ?? null, acceptsShortStay });
	}
	if (isGuest && r.status === "hold") {
		const holdExpiresMs = Math.max(r.holdExpiresMs ?? 0, holdExpiry(draft, r.createdMs));
		draft.update("reservations", r.id, { holdExpiresMs });
	}
	const hasChanged = !isSame(before.reservations[r.id], draft.state.reservations[r.id]);
	if (ctx.channel !== "staff" && r.status !== "hold" && hasChanged) {
		// 中身は予約のほうを見る。ここには項目の名前だけを残す（受信箱に個人情報を増やさない）
		draft.notify("changed", r.id, { code: "changed", fields });
	}
}

const KIND_OF_ACTION: Record<ReservationAction, LedgerEventKind> = {
	submit: "submitted",
	confirm: "confirmed",
	decline: "declined",
	seat: "seated",
	pay: "paid",
	leave: "left",
	cancel: "cancelled",
	no_show: "no_show",
	delete: "deleted",
	undo_seat: "undo_seat",
	undo_pay: "undo_pay",
	undo_leave: "undo_leave",
	undo_no_show: "undo_no_show",
	restore: "restored",
};
/** お金が動いている（消すと、返す先が分からなくなる） */
const OPEN_PAYMENTS: ReadonlySet<ReservationPaymentStatus> = new Set([
	"pending",
	"authorized",
	"captured",
	"partially_refunded",
	"fee_pending",
	"fee_paid",
]);
const RELEASED_PAYMENTS: ReadonlySet<ReservationPaymentStatus> = new Set(["refunded", "released", "waived"]);

export function checkPayment(draft: Draft, r: Reservation, action: ReservationAction): void {
	const { paymentStatus } = r;
	if (action === "delete" && OPEN_PAYMENTS.has(paymentStatus)) reject("payment_open", { paymentStatus });
	if (action === "undo_no_show" || action === "restore") {
		// まだ請求していなければ、押し間違いを戻せる（決済の側が、請求の予定を取りやめる）
		if (paymentStatus === "fee_paid") reject("payment_settled", { paymentStatus });
		if (RELEASED_PAYMENTS.has(paymentStatus)) draft.warn("payment_released", { paymentStatus });
	}
}

export function actOnReservation(draft: Draft, command: ReservationStatusCommand): void {
	const r = draft.reservation(command.id);
	const { ctx, state } = draft;
	const { action } = command;
	const at = draft.occurredMs;
	const rejection = rejectAction(action, {
		status: r.status,
		startAtMs: r.startMs,
		nowMs: at,
		isFromMedia: isFromMedia(r),
	});
	if (rejection === "invalid_transition") reject("invalid_transition", { action, status: r.status });
	if (rejection === "before_start") reject("before_start", { startMs: r.startMs });
	if (rejection === "media_owned") reject("media_owned", {});
	const isGuest = ctx.channel === "web" || ctx.channel === "ai";
	if (isGuest) checkGuestAction(draft, r, action);
	// サイトが取り消した予約を店だけで戻すと、サイトでは取消のまま別の客に売られる
	if (action === "restore" && r.cancelledBy === "media" && ctx.channel !== "media") reject("media_owned", {});
	checkPayment(draft, r, action);
	draft.mark("reservation", r.id, KIND_OF_ACTION[action]);
	const status = RESERVATION_TRANSITIONS[action].to;
	const set: Partial<Reservation> = { status };
	const update = () => draft.update("reservations", r.id, set);

	switch (action) {
		case "submit":
			set.holdExpiresMs = null;
			set.requestExpiresMs = requestExpiry(draft, r.startMs);
			update();
			announce(draft, r.id);
			return;
		case "confirm":
			set.confirmedMs = r.confirmedMs ?? at;
			set.holdExpiresMs = null;
			set.requestExpiresMs = null;
			update();
			draft.resolveInbox(r.id, ["request"]);
			if (r.status === "hold") announce(draft, r.id);
			return;
		case "seat":
			return seat(draft, r, command);
		case "pay":
			set.paidMs = at;
			if (command.billAmount !== undefined) set.billAmount = command.billAmount;
			checkDetails(set as Partial<ReservationDetails>);
			return update();
		case "leave": {
			set.leftMs = at;
			if (command.billAmount !== undefined) set.billAmount = command.billAmount;
			checkDetails(set as Partial<ReservationDetails>);
			update();
			const range = occupiedRange(state, r);
			// 帰った時刻で卓を空ける。予約の «予定の終わり» は書き換えない（滞在の実績と予定を比べるため）
			draft.setSeats(r.id, tableIdsOf(state, r.id), {
				startMs: range.startMs,
				endMs: Math.max(at, range.startMs + MINUTE),
			});
			return;
		}
		case "cancel":
		case "decline":
			set.cancelledMs = at;
			set.cancelledBy = command.cancelledBy ?? cancellerOf(draft);
			set.cancelReason = command.cancelReason ?? null;
			set.holdExpiresMs = null;
			set.requestExpiresMs = null;
			update();
			draft.refreshSeats(r.id);
			draft.resolveInbox(r.id, ["request", "new"]);
			if (r.status !== "hold") {
				if (ctx.channel !== "staff") draft.notify("cancelled", r.id, { code: "cancelled", by: set.cancelledBy });
				offerFreedSeat(draft, r);
			}
			return;
		case "no_show":
		case "delete":
			update();
			draft.refreshSeats(r.id);
			draft.resolveInbox(r.id, ["request", "new"]);
			return;
		case "undo_seat": {
			set.seatedMs = null;
			update();
			// 早く座った分を予約の時刻へ戻す
			const range = { startMs: r.startMs, endMs: Math.max(r.endMs, r.startMs + MINUTE) };
			if (tableIdsOf(state, r.id).length > 0) draft.setSeats(r.id, tableIdsOf(state, r.id), range, true);
			return keepOverlapOnlyIfNeeded(draft, r.id, range);
		}
		case "undo_pay":
			set.paidMs = null;
			return update();
		case "undo_leave": {
			set.leftMs = null;
			const range = {
				startMs: occupiedRange(state, r).startMs,
				endMs: Math.max(r.endMs, ctx.nowMs + state.settings.overrunStepMinutes * MINUTE),
			};
			const tableIds = tableIdsOf(state, r.id);
			const found = conflictsAt(state, tableIds, range, r.partySize, new Set([r.id])).reservationIds;
			const allowOverlap = settleConflicts(
				draft,
				{ ...r, isSeated: true },
				tableIds,
				range,
				found,
				command.onConflict ?? "reject",
			);
			update();
			return draft.setSeats(r.id, tableIds, range, allowOverlap);
		}
		case "undo_no_show":
		case "restore":
			// お断りした予約を戻すと、ここで初めて受けたことになる
			set.confirmedMs = r.confirmedMs ?? at;
			set.cancelledMs = null;
			set.cancelledBy = null;
			set.cancelReason = null;
			update();
			return reoccupy(draft, r.id, command);
	}
}

function checkGuestAction(draft: Draft, r: Reservation, action: ReservationAction): void {
	const { settings } = draft.state;
	const isOwnStep = action === "submit" || action === "confirm" || action === "cancel";
	// «返事してから受ける» 店で、客が自分の予約を確定にできてはいけない
	const isSelfApproval = action === "confirm" && (r.status !== "hold" || settings.webConfirmMode === "request");
	if (!isOwnStep || isSelfApproval) reject("invalid_transition", { action, status: r.status });
	const deadlineMs = r.startMs - settings.webChangeDeadlineMinutes * MINUTE;
	if (action === "cancel" && r.status === "confirmed" && draft.ctx.nowMs > deadlineMs) {
		reject("change_deadline_passed", { deadlineMs });
	}
}

const cancellerOf = (draft: Draft) =>
	draft.ctx.actor.kind === "system"
		? "system"
		: draft.ctx.channel === "media"
			? "media"
			: draft.ctx.channel === "staff"
				? "store"
				: "guest";

function seat(draft: Draft, r: Reservation, command: ReservationStatusCommand): void {
	const { state } = draft;
	const at = draft.occurredMs;
	// 明日の予約を «来店» にする押し間違い
	if (r.serviceDate > serviceDateOf(state, at)) reject("before_start", { startMs: r.startMs });
	const chosen = command.tableIds && command.tableIds.length > 0 ? command.tableIds : tableIdsOf(state, r.id);
	if (chosen.length === 0) {
		if (!draft.isBinding) reject("table_required", {});
		// 切れている間に «来店» だけが押された。目の前にいるので受けて、卓は人に決めてもらう
		draft.update("reservations", r.id, { status: "seated", seatedMs: at, arrivedMs: r.arrivedMs ?? at });
		draft.refreshSeats(r.id);
		return draft.notify("overlap", r.id, { code: "seated_without_table", partySize: r.partySize });
	}
	const isSameTables = chosen.join("|") === tableIdsOf(state, r.id).join("|");
	const startMs = Math.min(at, r.startMs);
	// 予定の終わりより後に座ったときだけ、予約と同じ長さを取り直す
	const endMs = at < r.endMs ? r.endMs : at + Math.min(r.endMs - r.startMs, DAY);
	const wasOverlapping = seatsOf(state, r.id).some((row) => row.allowOverlap);
	const placement = placeOn(
		draft,
		{
			id: r.id,
			startMs: r.startMs,
			partySize: r.partySize,
			seatTypeId: null,
			courses: [],
			durationMinutes: null,
			isPrivateHire: r.isPrivateHire,
			override: null,
			isLenient: true,
			isSeated: true,
		},
		{
			tableIds: chosen,
			onConflict:
				command.onConflict ?? (draft.ctx.isReplay ? "force" : isSameTables && wasOverlapping ? "overlap" : "reject"),
			range: { startMs, endMs },
			skipsRules: true,
		},
	);
	draft.update("reservations", r.id, {
		status: "seated",
		seatedMs: at,
		arrivedMs: r.arrivedMs ?? at,
		...(endMs === r.endMs ? {} : { endMs }),
	});
	draft.setSeats(r.id, chosen, { startMs, endMs }, placement.allowOverlap);
	draft.resolveInbox(r.id, ["new"]);
}

/** 重ねなくてよいなら «重ねてよい» の印を外す */
function keepOverlapOnlyIfNeeded(draft: Draft, id: string, range: { startMs: number; endMs: number }): void {
	const tableIds = tableIdsOf(draft.state, id);
	if (tableIds.length > 0) draft.setSeats(id, tableIds, range, !isFree(draft, id, range));
}

/** 取り消した予約を戻す。元の卓が空いていればそこへ、埋まっていれば別の卓へ */
function reoccupy(draft: Draft, id: string, command: ReservationStatusCommand): void {
	const r = draft.reservation(id);
	const range = { startMs: r.startMs, endMs: r.endMs };
	if (r.isPrivateHire || isFree(draft, id, range)) {
		const tableIds = tableIdsOf(draft.state, id);
		if (r.isPrivateHire && !isFree(draft, id, range)) {
			reject("private_hire_conflict", { partySize: r.partySize, ...range, shortStay: null });
		}
		return draft.setSeats(id, tableIds, range);
	}
	const request: PlaceRequest = {
		id,
		startMs: r.startMs,
		partySize: r.partySize,
		seatTypeId: r.seatTypeId,
		courses: [],
		durationMinutes: Math.round((r.endMs - r.startMs) / MINUTE),
		isPrivateHire: false,
		override: null,
		isLenient: true,
		keepsStart: true,
	};
	const current = tableIdsOf(draft.state, id);
	const placement =
		(command.onConflict === "overlap" || command.onConflict === "displace") && current.length > 0
			? placeOn(draft, request, { tableIds: current, onConflict: command.onConflict, range, skipsRules: true })
			: placeAuto(draft, request);
	draft.setSeats(id, placement.tableIds, range, placement.allowOverlap);
	const isMoved = placement.tableIds.join("|") !== current.join("|");
	if (isMoved && r.lockKind === "table") draft.update("reservations", id, { lockKind: "none", lockReason: null });
	reportUnplaced(draft, id, placement);
}

/** 空いた席に入れそうな «キャンセル待ち» の人がいれば、受信箱で知らせる */
function offerFreedSeat(draft: Draft, r: Reservation): void {
	const { state } = draft;
	if (r.startMs <= draft.ctx.nowMs) return;
	const tables = tableIdsOf(state, r.id).flatMap((id) => (state.tables[id] ? [state.tables[id]] : []));
	if (tables.length === 0) return;
	const matches = waitlistMatches(state, {
		startMs: r.startMs,
		endMs: r.endMs,
		minParty: Math.min(...tables.map((table) => table.minParty)),
		maxParty: tables.reduce((sum, table) => sum + table.maxParty, 0),
		seatTypeIds: tables.map((table) => table.seatTypeId),
	});
	if (matches.length === 0) return;
	draft.notify("waitlist", r.id, {
		code: "seat_opened",
		startMs: r.startMs,
		endMs: r.endMs,
		waitlistIds: matches.map((entry) => entry.id),
	});
}

export function markReservation(draft: Draft, command: ReservationMark): void {
	const r = draft.reservation(command.id);
	if (r.status !== "confirmed") reject("not_editable", { status: r.status, field: command.mark });
	const at = command.isOn ? draft.occurredMs : null;
	if (command.mark === "arrived") {
		draft.mark("reservation", r.id, command.isOn ? "arrived" : "changed");
		return draft.update("reservations", r.id, { arrivedMs: at });
	}
	draft.mark("reservation", r.id, command.isOn ? "guest_confirmed" : "changed");
	draft.update("reservations", r.id, { guestConfirmedMs: at });
}

export function extendReservation(draft: Draft, command: ReservationExtend): void {
	const r = draft.reservation(command.id);
	const { state } = draft;
	if (!OCCUPYING_STATUSES.includes(r.status)) reject("not_editable", { status: r.status, field: "endMs" });
	const { startMs } = occupiedRange(state, r);
	check(Number.isFinite(command.endMs) && command.endMs > startMs && command.endMs - startMs <= DAY, "endMs");
	const tableIds = tableIdsOf(state, r.id);
	const range = { startMs, endMs: command.endMs };
	let allowOverlap = seatsOf(state, r.id).some((row) => row.allowOverlap);
	if (tableIds.length > 0) {
		const found = conflictsAt(state, tableIds, range, r.partySize, new Set([r.id]));
		if (command.endMs > occupiedRange(state, r).endMs || !allowOverlap) {
			allowOverlap = settleConflicts(
				draft,
				r,
				tableIds,
				range,
				found.reservationIds,
				command.onConflict ?? (draft.ctx.isReplay ? "force" : "reject"),
			);
		}
	}
	draft.mark("reservation", r.id, "extended");
	draft.update("reservations", r.id, { endMs: command.endMs });
	draft.setSeats(r.id, tableIds, range, allowOverlap);
}
