/**
 * #2194 «この予約をどの卓に置くか» を決めて、台帳に書く。
 *
 * 【設計】
 * - 自動: 規則と空きを見て、必要なら動かしてよい予約を動かして入れる（seating.ts）。
 * - 店の人が卓を選んだ: 規則を超えられるが、ぶつかる相手がいれば必ず相手の名指しと «動かせば入る案» を返す。
 * - 客ともう約束している予約（提携サイト・切れている間の電話）は断らない。入らなければ «未配置» で残し、
 *   受信箱で人に渡す。黙って消えるのがいちばん困るため。
 */
import type { BookingChannel, MoveProposal, ProposedMove, RejectReason } from "../availability";
import { DEFAULT_SEATING_LIMITS, type SeatingMove } from "../seating";
import type { CourseOrder, OnConflict } from "./commands";
import { AUTO_ASSIGN_ACTOR, type Draft } from "./draft";
import { reject, type AvailabilityDetails } from "./reasons";
import {
	buildPlan,
	conflictsAt,
	findGroup,
	isReleasable,
	judgePlacement,
	occupiedRange,
	proposedMovesOf,
	seatNeedOf,
	tablesForCourses,
	tableIdsOf,
	type LedgerJudgement,
} from "./select";
import type { LedgerActor, LedgerState } from "./types";

const MINUTE = 60_000;

export type PlaceRequest = {
	id: string;
	startMs: number;
	partySize: number;
	seatTypeId: string | null;
	courses: readonly CourseOrder[];
	durationMinutes: number | null;
	isPrivateHire: boolean;
	override: string | null;
	/** 上限・営業時間などの規則を警告だけにする（目の前にいる客） */
	isLenient?: boolean;
	keepsStart?: boolean;
	ignoresLead?: boolean;
	acceptsShortStay?: boolean;
	/** 配席の確定後に、席の移動の確認を求めてよい操作か（予約の登録だけ。#2302） */
	asksToMove?: boolean;
	confirmedMoves?: MoveProposal | null;
	/** この操作で着席中になる、または着席中の組 */
	isSeated?: boolean;
	/** この卓のままで足りるなら、席を動かさない（時刻や人数の変更） */
	preferTableIds?: readonly string[];
};
export type Placement = {
	endMs: number;
	servicePeriodId: string | null;
	tableIds: readonly string[];
	allowOverlap: boolean;
	/** 卓を決められなかった理由。決まったら null */
	unplaced: RejectReason | null;
	/** 滞在を縮めれば入る長さ（卓が決まらなかったとき） */
	shortStay?: AvailabilityDetails["shortStay"];
};

/** 提携サイトの予約は、受けたあとは店の人が入れたのと同じ（店のネット受付の規則で断らない） */
const ruleChannel = (draft: Draft): BookingChannel => (draft.isBinding ? "staff" : draft.ctx.channel);

function judge(
	draft: Draft,
	request: PlaceRequest,
	isTableChosen: boolean,
	confirmedMoves?: MoveProposal,
): LedgerJudgement {
	return judgePlacement(draft.state, request.startMs, {
		nowMs: draft.ctx.nowMs,
		channel: ruleChannel(draft),
		partySize: request.partySize,
		seatTypeId: request.seatTypeId,
		courses: request.courses,
		durationMinutes: request.durationMinutes,
		isPrivateHire: request.isPrivateHire,
		exceptId: request.id,
		isStoreOffline: draft.ctx.isStoreOffline,
		ignoresLead: request.ignoresLead,
		keepsStart: request.keepsStart,
		isTableChosen,
		proposesMoves: request.asksToMove && !draft.isBinding && !draft.ctx.isOffline,
		confirmedMoves,
	});
}

const detailsOf = (request: PlaceRequest, judged: LedgerJudgement): AvailabilityDetails => ({
	partySize: request.partySize,
	startMs: request.startMs,
	endMs: judged.endMs,
	shortStay: judged.shortStay && {
		durationMinutes: judged.shortStay.durationMinutes,
		endMs: judged.shortStay.endMs,
	},
});

/** 規則に反していても店の人が受けると決めているか */
const canPass = (draft: Draft, request: PlaceRequest) =>
	draft.isBinding || (draft.isStaff && (request.isLenient === true || !!request.override));

export function placeAuto(draft: Draft, request: PlaceRequest): Placement {
	if (request.preferTableIds && request.preferTableIds.length > 0) {
		const kept = keepTables(draft, request, request.preferTableIds);
		if (kept) return kept;
	}
	let judged = judge(draft, request, false);
	if (request.acceptsShortStay && judged.shortStay) {
		judged = judge(draft, { ...request, durationMinutes: judged.shortStay.durationMinutes }, false);
	}
	// 後から届いた操作では、確認があっても席を移さない。受けた予約は «未配置» で残し、受信箱で知らせる
	const confirmed = draft.isBinding ? null : request.confirmedMoves;
	if (confirmed) judged = judgeConfirmed(draft, request, judged, confirmed);
	const base = { endMs: judged.endMs, servicePeriodId: judged.servicePeriodId, allowOverlap: false };
	if (judged.reason) {
		const details = detailsOf(request, judged);
		const passes = canPass(draft, request);
		if (judged.moveProposal) reject("moves_unconfirmed", { ...details, moveProposal: judged.moveProposal });
		if (!judged.canOverride || !passes) {
			if (draft.isBinding) {
				return { ...base, tableIds: [], unplaced: judged.reason, shortStay: details.shortStay };
			}
			reject(judged.reason, details, judged.canOverride && draft.isStaff);
		}
		draft.warn(judged.reason, details);
		if (judged.reason === "private_hire_conflict") {
			return { ...base, tableIds: judged.tableIds, allowOverlap: true, unplaced: null };
		}
	}
	applyMoves(draft, judged.moves, judged.virtualIds, confirmed ? draft.ctx.actor : AUTO_ASSIGN_ACTOR);
	return { ...base, tableIds: judged.tableIds, unplaced: null };
}

/**
 * #2302 スタッフが確認した席の移動で受けられるかを、いまの台帳で確かめる。
 *
 * 【設計】案を作り直して見比べるのではなく、«確認した移動だけ» を許した配席で同じ結果になるかを見る。
 * 作り直した案と比べると、関係のない卓の予約が変わっただけでも案が変わり、確認のやり直しを何度も求める。
 * 移さずに受けられるようになっていた場合も、確認した内容とは違うので登録しない
 */
function judgeConfirmed(
	draft: Draft,
	request: PlaceRequest,
	judged: LedgerJudgement,
	confirmed: MoveProposal,
): LedgerJudgement {
	const isOpen = judged.reason === null || judged.tableIds.length > 0;
	// 貸切・休業など、席を移しても変わらない理由
	if (!isOpen && judged.reason !== "full") return judged;
	const details = detailsOf(request, judged);
	if (!isOpen && (draft.ctx.isOffline || draft.ctx.isStoreOffline)) reject("moves_offline", details);
	if (!isOpen && confirmed.moves.every((move) => isUnchanged(draft.state, move))) {
		const moved = judge(draft, request, false, confirmed);
		const moves = proposedMovesOf(draft.state, moved.moves, moved.virtualIds);
		if (isSameTables(moved.tableIds, confirmed.tableIds) && isSameMoves(moves, confirmed.moves)) return moved;
	}
	return reject("moves_changed", { ...details, moveProposal: judged.moveProposal, isOpen });
}

const isSameTables = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && a.every((id) => b.includes(id));
const isSameMoves = (a: readonly ProposedMove[], b: readonly ProposedMove[]) =>
	a.length === b.length &&
	a.every((move) => b.some((other) => other.reservationId === move.reservationId && isSameTables(other.to, move.to)));
/** 確認した予約が、同じ時刻・人数・卓のままか */
function isUnchanged(state: LedgerState, move: ProposedMove): boolean {
	const r = state.reservations[move.reservationId];
	return (
		r?.startMs === move.startMs &&
		r.partySize === move.partySize &&
		isSameTables(tableIdsOf(state, move.reservationId), move.from)
	);
}

/** いまの卓のままで規則も空きも足りるなら、席を動かさない */
function keepTables(draft: Draft, request: PlaceRequest, tableIds: readonly string[]): Placement | null {
	const judged = judge(draft, request, true);
	if (judged.reason) {
		if (!judged.canOverride || !canPass(draft, request)) {
			reject(judged.reason, detailsOf(request, judged), judged.canOverride && draft.isStaff);
		}
	}
	const range = { startMs: request.startMs, endMs: judged.endMs };
	const capacity = capacityOf(draft.state, tableIds);
	const found = conflictsAt(draft.state, tableIds, range, request.partySize, new Set([request.id]));
	const allowed = tablesForCourses(draft.state, request.courses);
	const fits =
		capacity.isKnown &&
		(!allowed || tableIds.every((id) => allowed.has(id))) &&
		request.partySize <= capacity.maxParty &&
		found.reservationIds.length + found.turnoverIds.length + found.blockIds.length === 0 &&
		(!request.seatTypeId || tableIds.every((id) => draft.state.tables[id]?.seatTypeId === request.seatTypeId));
	if (!fits) return null;
	if (judged.reason) draft.warn(judged.reason, detailsOf(request, judged));
	return {
		endMs: judged.endMs,
		servicePeriodId: judged.servicePeriodId,
		tableIds,
		allowOverlap: false,
		unplaced: null,
	};
}

/** actor: だれが移したことにするか。スタッフが確認した移動は、自動の配席と区別して本人の名前で残す（#2302） */
export function applyMoves(
	draft: Draft,
	moves: readonly SeatingMove[],
	virtualIds?: ReadonlySet<string>,
	actor: LedgerActor = AUTO_ASSIGN_ACTOR,
): void {
	for (const move of moves) {
		// まだ卓の無い予約のために取っておいた席が動いただけなら、書くものは無い
		if (virtualIds?.has(move.bookingId)) continue;
		draft.mark("reservation", move.bookingId, "table_moved", actor);
		draft.setSeats(move.bookingId, move.to);
	}
}

function capacityOf(state: LedgerState, tableIds: readonly string[]) {
	const tables = tableIds.map((id) => state.tables[id]);
	const isKnown = tables.every((table) => table?.isActive);
	const group = tableIds.length > 1 ? findGroup(state, tableIds) : null;
	return {
		isKnown,
		isJoined: tableIds.length <= 1 || group !== null,
		minParty: group?.minParty ?? tables[0]?.minParty ?? 1,
		maxParty: group?.maxParty ?? tables.reduce((sum, table) => sum + (table?.maxParty ?? 0), 0),
	};
}

export type ChosenTables = {
	tableIds: readonly string[];
	onConflict: OnConflict;
	/** 実際に使い始める時刻（早く着いた客）。省くと予約の時刻 */
	range?: { startMs: number; endMs: number };
	/** 時刻・上限の規則を見ない（席だけの変更） */
	skipsRules?: boolean;
};

/** 店の人が選んだ卓に置く */
export function placeOn(draft: Draft, request: PlaceRequest, chosen: ChosenTables): Placement {
	const { state } = draft;
	const { tableIds } = chosen;
	if (tableIds.length === 0 || new Set(tableIds).size !== tableIds.length)
		reject("invalid_input", { field: "tableIds" });
	for (const id of tableIds) if (!state.tables[id]) reject("not_found", { entity: "table", id });
	const inactive = tableIds.filter((id) => !state.tables[id].isActive);
	if (inactive.length > 0) reject("table_inactive", { tableIds: inactive });

	const passes = canPass(draft, request);
	let endMs = chosen.range?.endMs ?? 0;
	let servicePeriodId: string | null = null;
	if (!chosen.skipsRules) {
		const judged = judge(draft, request, true);
		if (judged.reason) {
			if (!passes || !judged.canOverride) {
				reject(judged.reason, detailsOf(request, judged), judged.canOverride && draft.isStaff);
			}
			draft.warn(judged.reason, detailsOf(request, judged));
		}
		if (!chosen.range) endMs = judged.endMs;
		servicePeriodId = judged.servicePeriodId;
	}
	const range = chosen.range ?? { startMs: request.startMs, endMs };

	const capacity = capacityOf(state, tableIds);
	if (!request.isPrivateHire) {
		if (!capacity.isJoined) {
			if (!passes) reject("tables_not_joinable", { tableIds }, true);
			draft.warn("tables_not_joinable", { tableIds });
		}
		if (request.partySize > capacity.maxParty) {
			const details = { tableIds, partySize: request.partySize, maxParty: capacity.maxParty };
			if (!passes) reject("over_capacity", details, true);
			draft.warn("over_capacity", details);
		}
		if (request.partySize < capacity.minParty) {
			draft.warn("under_min_party", { tableIds, partySize: request.partySize, minParty: capacity.minParty });
		}
		if (request.seatTypeId && tableIds.some((id) => state.tables[id].seatTypeId !== request.seatTypeId)) {
			draft.warn("seat_type_mismatch", { seatTypeId: request.seatTypeId, tableIds });
		}
	}

	const found = conflictsAt(state, tableIds, range, request.partySize, new Set([request.id]));
	if (found.blockIds.length > 0) {
		const details = { tableIds, blockIds: found.blockIds };
		if (!passes && chosen.onConflict !== "overlap") reject("table_blocked", details, true);
		draft.warn("table_blocked", details);
	}
	if (found.turnoverIds.length > 0) draft.warn("turnover_short", { reservationIds: found.turnoverIds });
	const allowOverlap = settleConflicts(draft, request, tableIds, range, found.reservationIds, chosen.onConflict);
	return { endMs, servicePeriodId, tableIds, allowOverlap, unplaced: null };
}

/** ぶつかった相手をどうするか。重ねて置くことになったら true */
export function settleConflicts(
	draft: Draft,
	request: Pick<PlaceRequest, "id" | "partySize" | "isSeated">,
	tableIds: readonly string[],
	range: { startMs: number; endMs: number },
	conflictIds: readonly string[],
	onConflict: OnConflict,
): boolean {
	if (conflictIds.length === 0) return false;
	const overlapDetails = { tableIds, reservationIds: conflictIds };
	if (onConflict === "overlap") {
		draft.warn("table_occupied", { ...overlapDetails, suggestion: null });
		return true;
	}
	const suggestion = suggestMoves(draft.state, draft.ctx.nowMs, request.id, tableIds, range, conflictIds);
	if (onConflict === "reject") reject("table_occupied", { ...overlapDetails, suggestion });
	if (suggestion) {
		applyMoves(draft, suggestion);
		return false;
	}
	if (onConflict === "force") {
		draft.warn("table_occupied", { ...overlapDetails, suggestion: null });
		reportOverlap(draft, request, range.startMs, overlapDetails);
		return true;
	}
	const fixed = conflictIds.filter((id) => !isReleasable(draft.state, draft.state.reservations[id]));
	if (fixed.length > 0) reject("not_movable", { reservationIds: fixed });
	return reject("table_occupied", { ...overlapDetails, suggestion: null });
}

/**
 * 席の重複を、卓を変更する側の予約に付けて知らせる。相手の予約は payload.reservationIds に入れる。
 *
 * 【設計】先に着席している組は動かせないので、着席していない側を対象にする。どちらも着席中か、どちらも来店前なら、
 * 開始が遅い側を対象にする。延長のたびに呼ばれるため、同じ予約の未対応の項目があれば相手だけを足す。
 */
function reportOverlap(
	draft: Draft,
	request: Pick<PlaceRequest, "id" | "isSeated">,
	startMs: number,
	{ tableIds, reservationIds }: { tableIds: readonly string[]; reservationIds: readonly string[] },
): void {
	const { state } = draft;
	const isSeated = (id: string) => ["seated", "paid"].includes(state.reservations[id]?.status ?? "");
	const mine = { isSeated: request.isSeated ?? isSeated(request.id), startMs };
	const pairs = new Map<string, string[]>();
	for (const id of reservationIds) {
		const other = { isSeated: isSeated(id), startMs: occupiedRange(state, state.reservations[id]).startMs };
		const isOtherMoved = mine.isSeated === other.isSeated ? other.startMs > mine.startMs : mine.isSeated;
		const [moved, kept] = isOtherMoved ? [id, request.id] : [request.id, id];
		pairs.set(moved, [...(pairs.get(moved) ?? []), kept]);
	}
	for (const [moved, kept] of pairs) {
		const open = Object.values(draft.state.inbox).find(
			(item) => item.status === "open" && item.reservationId === moved && item.payload.code === "overlapped",
		);
		if (!open) {
			draft.notify("overlap", moved, { code: "overlapped", tableIds, reservationIds: kept });
			continue;
		}
		const known = Array.isArray(open.payload.reservationIds) ? (open.payload.reservationIds as string[]) : [];
		const added = kept.filter((id) => !known.includes(id));
		if (added.length === 0) continue;
		draft.update("inbox_items", open.id, {
			payload: { ...open.payload, tableIds, reservationIds: [...known, ...added] },
		});
	}
}

/** ぶつかった相手の行き先。1 組でも行き先が無ければ null */
export function suggestMoves(
	state: LedgerState,
	nowMs: number,
	requestId: string,
	tableIds: readonly string[],
	range: { startMs: number; endMs: number },
	conflictIds: readonly string[],
): SeatingMove[] | null {
	const conflicts = conflictIds.map((id) => state.reservations[id]);
	if (conflicts.some((r) => !isReleasable(state, r))) return null;
	const gap = state.settings.turnoverMinutes * MINUTE;
	const { plan, virtualIds } = buildPlan(state, {
		nowMs,
		exceptIds: new Set([requestId, ...conflictIds]),
		countsUnassigned: true,
		extra: [
			{
				id: requestId,
				partySize: Math.max(1, ...tableIds.map((id) => state.tables[id].maxParty)),
				startMs: range.startMs,
				endMs: range.endMs + gap,
				tableIds,
				seatTypeId: null,
				isFixed: true,
			},
		],
	});
	const before = new Map<string, readonly string[]>();
	// 行き先の少ない大きい組から決める
	for (const r of [...conflicts].sort((a, b) => b.partySize - a.partySize || a.startMs - b.startMs)) {
		const occupied = occupiedRange(state, r);
		const item = {
			id: r.id,
			partySize: r.partySize,
			startMs: occupied.startMs,
			endMs: occupied.endMs + gap,
			...seatNeedOf(state, r),
			isFixed: false,
		};
		const placed = plan.tryPlace(item, DEFAULT_SEATING_LIMITS);
		if (!placed.ok) return null;
		plan.apply(item, placed);
		before.set(r.id, tableIdsOf(state, r.id));
		for (const move of placed.moves) {
			if (!virtualIds.has(move.bookingId)) before.set(move.bookingId, tableIdsOf(state, move.bookingId));
		}
	}
	return [...before]
		.map(([bookingId, from]) => ({ bookingId, from, to: plan.assignmentOf(bookingId)! }))
		.filter((move) => move.from.join("|") !== move.to.join("|"));
}

const UNASSIGNED: ReadonlySet<unknown> = new Set(["unassigned"]);

/** 卓が決まらなかった予約を受信箱へ回す。#2364 前の日時・人数で出した知らせは閉じ、いまの 1 件だけを残す */
export function reportUnplaced(draft: Draft, id: string, placement: Placement): void {
	if (!placement.unplaced) return;
	const r = draft.reservation(id);
	draft.closeOverlap(id, UNASSIGNED);
	draft.notify("overlap", id, {
		code: "unassigned",
		reason: placement.unplaced,
		startMs: r.startMs,
		partySize: r.partySize,
		shortStay: placement.shortStay ?? null,
	});
}

/** 元の卓が空いていれば true（取り消しを元に戻すとき） */
export function isFree(draft: Draft, id: string, range: { startMs: number; endMs: number }): boolean {
	const tableIds = tableIdsOf(draft.state, id);
	if (tableIds.length === 0) return false;
	if (tableIds.some((tableId) => !draft.state.tables[tableId]?.isActive)) return false;
	const { partySize } = draft.reservation(id);
	const found = conflictsAt(draft.state, tableIds, range, partySize, new Set([id]));
	return found.reservationIds.length === 0 && found.blockIds.length === 0;
}
