/**
 * #2194 何件もの予約をまとめて動かす（開店が遅れて全部 30 分ずらす・使えなくなった卓の予約をほかへ移す）。
 *
 * 【設計】予行（planMoveMany）と適用（reservation.move_many）を分ける。予行は台帳を変えずに
 * «どの予約が・どこから・どこへ» の一覧を作り、店の人はそれを見てから当てる。適用は一覧をそのまま受け取り、
 * 見せたあとに 1 件でも変わっていれば全部やめる（見せていない動き方をさせない）。
 * 1 回の操作なので batchId は 1 つで、batch.undo 1 回で全部戻る。
 */
import { isOccupying } from "../reservationStatus";
import type { ReservationMoveMany } from "./commands";
import type { Draft } from "./draft";
import { placeOn } from "./placement";
import { reject, type LedgerReasonCode } from "./reasons";
import { checkDay, checkDayOpen, checkOwnDay, ordersOf } from "./reservation";
import { buildPlan, conflictsAt, isFromMedia, judgePlacement, seatNeedOf, tableIdsOf } from "./select";
import { closeReseated } from "./settled";
import type { LedgerState, Reservation } from "./types";

const MINUTE = 60_000;
export const MAX_MOVE_MANY = 200;

const sameTables = (a: readonly string[], b: readonly string[]) => [...a].sort().join("|") === [...b].sort().join("|");

export type MoveManyInput = {
	/** 動かす予約。省くと «使えなくなる卓» に居る全部 */
	ids?: readonly string[];
	/** 全部を同じだけずらす。負なら早める */
	shiftMinutes?: number;
	/** 使えなくなる卓 */
	avoidTableIds?: readonly string[];
};
export type PlannedMove = ReservationMoveMany["moves"][number] & {
	/** 頼まれてはいないが、場所を空けるために動かす予約 */
	isExtra: boolean;
};
export type MoveManyPlan = {
	/** そのまま decide に渡せる。動かすものが無い・入らない予約があるときは null */
	command: ReservationMoveMany | null;
	moves: readonly PlannedMove[];
	/** 動かせない予約。canOverride だけなら、理由を付けて command を送れば通る。ほかは ids から外してやり直す */
	problems: readonly { id: string; code: LedgerReasonCode; canOverride: boolean }[];
};

export function planMoveMany(state: LedgerState, input: MoveManyInput, nowMs: number): MoveManyPlan {
	const shiftMs = (input.shiftMinutes ?? 0) * MINUTE;
	const avoided = new Set(input.avoidTableIds ?? []);
	const isAvoided = (tableId: string) => avoided.has(tableId);
	const ids =
		input.ids ??
		Object.values(state.reservations)
			.filter((r) => canMove(state, r) && tableIdsOf(state, r.id).some(isAvoided))
			.map((r) => r.id);
	const problems: { id: string; code: LedgerReasonCode; canOverride: boolean }[] = [];
	const targets: Reservation[] = [];
	for (const id of new Set(ids)) {
		const r = state.reservations[id];
		if (!r) problems.push({ id, code: "not_found", canOverride: false });
		else if (!canMove(state, r) || (r.isPrivateHire && tableIdsOf(state, id).some(isAvoided))) {
			problems.push({ id, code: "not_movable", canOverride: false });
		} else targets.push(r);
	}
	// 行き先の少ない大きい組から
	targets.sort((a, b) => b.partySize - a.partySize || a.startMs - b.startMs || (a.id < b.id ? -1 : 1));

	// 先に全部立ってもらう。1 件ずつ動かすと、一緒にずれるはずの後ろの組とぶつかって見える
	const seats = { ...state.seats };
	const reservations = { ...state.reservations };
	for (const r of targets) {
		delete seats[r.id];
		reservations[r.id] = { ...r, startMs: r.startMs + shiftMs, endMs: r.endMs + shiftMs };
	}
	const next: LedgerState = { ...state, seats, reservations };

	const waiting: Reservation[] = [];
	for (const { id } of targets) {
		const r = reservations[id];
		if (shiftMs !== 0) {
			const code = rejectTime(next, r, nowMs);
			if (code) problems.push({ id, code: code.reason, canOverride: code.canOverride });
		}
		const tableIds = tableIdsOf(state, id);
		// もともと卓の無い予約は、時刻だけをずらす
		if (tableIds.length === 0) continue;
		const range = { startMs: r.startMs, endMs: r.endMs };
		const found = conflictsAt(next, tableIds, range, r.partySize, new Set([id]));
		if (tableIds.some(isAvoided) || found.reservationIds.length + found.blockIds.length > 0) {
			waiting.push(r);
			continue;
		}
		seats[id] = state.seats[id].map((seat) => ({ ...seat, ...range }));
	}

	const waitingIds = new Set(waiting.map((r) => r.id));
	const { plan, virtualIds } = buildPlan(
		{ ...next, blocks: { ...state.blocks, ...blocksOf(avoided) } },
		{ nowMs, exceptIds: waitingIds, countsUnassigned: true },
	);
	const extras = new Set<string>();
	for (const r of waiting) {
		const item = {
			id: r.id,
			partySize: r.partySize,
			startMs: r.startMs,
			endMs: r.endMs + state.settings.turnoverMinutes * MINUTE,
			...seatNeedOf(state, r),
			isFixed: true,
		};
		const placed = r.isPrivateHire ? null : plan.tryPlace(item);
		if (!placed?.ok) {
			const code = placed?.reason === "no_table_for_party" ? placed.reason : "full";
			problems.push({ id: r.id, code, canOverride: false });
			continue;
		}
		plan.apply(item, placed);
		for (const move of placed.moves) if (!virtualIds.has(move.bookingId)) extras.add(move.bookingId);
	}

	const targetIds = targets.map((r) => r.id);
	const moves = [...targetIds, ...[...extras].filter((id) => !targetIds.includes(id))]
		.map((id): PlannedMove => {
			const before = state.reservations[id];
			const after = reservations[id];
			const from = tableIdsOf(state, id);
			const isReseated = waitingIds.has(id) || extras.has(id);
			const to = (isReseated && plan.assignmentOf(id)) || tableIdsOf(next, id);
			return {
				id,
				from: { startMs: before.startMs, tableIds: from },
				to: { startMs: after.startMs, tableIds: to.length > 0 ? to : from },
				isExtra: !targetIds.includes(id),
			};
		})
		.filter((move) => move.from.startMs !== move.to.startMs || !sameTables(move.from.tableIds, move.to.tableIds))
		.sort((a, b) => a.from.startMs - b.from.startMs || (a.id < b.id ? -1 : 1));
	const isBlocked = problems.some((problem) => !problem.canOverride) || moves.length > MAX_MOVE_MANY;
	const command: ReservationMoveMany | null =
		isBlocked || moves.length === 0
			? null
			: { type: "reservation.move_many", moves: moves.map(({ id, from, to }) => ({ id, from, to })) };
	return { command, moves, problems };
}

/** 座っている客は、まとめては動かさない（席移動は 1 組ずつ、目の前で確かめる） */
const canMove = (state: LedgerState, r: Reservation) =>
	isOccupying(r.status) && r.status !== "seated" && r.status !== "paid" && r.serviceDate === state.serviceDate;

function rejectTime(state: LedgerState, r: Reservation, nowMs: number) {
	if (isFromMedia(r)) return { reason: "media_owned" as const, canOverride: true };
	const judged = judgePlacement(state, r.startMs, {
		nowMs,
		channel: "staff",
		partySize: r.partySize,
		courses: ordersOf(state.courseLines[r.id] ?? []),
		durationMinutes: (r.endMs - r.startMs) / MINUTE,
		isPrivateHire: r.isPrivateHire,
		exceptId: r.id,
		isTableChosen: true,
	});
	return judged.reason ? { reason: judged.reason, canOverride: judged.canOverride } : null;
}

/** 使えなくなる卓を、その日いっぱいのブロックとして扱う */
const blocksOf = (tableIds: ReadonlySet<string>) =>
	Object.fromEntries(
		[...tableIds].map((tableId) => [
			`avoid:${tableId}`,
			{ id: `avoid:${tableId}`, tableId, startMs: 0, endMs: Number.MAX_SAFE_INTEGER, reason: null, seriesId: null },
		]),
	);

export function moveMany(draft: Draft, command: ReservationMoveMany): void {
	const { state } = draft;
	const { moves } = command;
	const override = command.override ?? null;
	const ids = moves.map((move) => move.id);
	if (moves.length === 0 || moves.length > MAX_MOVE_MANY || new Set(ids).size !== ids.length) {
		reject("invalid_input", { field: "moves" });
	}
	checkDayOpen(draft, override);
	const stale: string[] = [];
	const fixed: string[] = [];
	for (const { id, from } of moves) {
		const r = draft.reservation(id);
		checkOwnDay(draft, r);
		if (!canMove(state, r)) fixed.push(id);
		else if (r.startMs !== from.startMs || !sameTables(tableIdsOf(state, id), from.tableIds)) stale.push(id);
	}
	if (fixed.length > 0) reject("not_movable", { reservationIds: fixed });
	if (stale.length > 0) reject("plan_stale", { reservationIds: stale });

	for (const { id, to } of moves) {
		const r = draft.reservation(id);
		const shiftMs = to.startMs - r.startMs;
		draft.mark("reservation", id, shiftMs === 0 ? "table_moved" : "changed");
		draft.setSeats(id, []);
		if (shiftMs === 0) continue;
		checkDay(draft, to.startMs);
		if (isFromMedia(r) && !draft.isBinding) {
			if (!override) reject("media_owned", {}, true);
			draft.warn("media_owned", {});
		}
		draft.update("reservations", id, {
			startMs: to.startMs,
			endMs: r.endMs + shiftMs,
			// 日時が変わったら «行きます» の返事は取り直す
			guestConfirmedMs: null,
		});
	}
	for (const { id, from, to } of moves) {
		const r = draft.reservation(id);
		const range = { startMs: r.startMs, endMs: r.endMs };
		if (to.tableIds.length === 0) {
			if (from.tableIds.length > 0) reject("table_required", {});
			continue;
		}
		const isRetimed = from.startMs !== to.startMs;
		const placement = placeOn(
			draft,
			{
				id,
				startMs: r.startMs,
				partySize: r.partySize,
				seatTypeId: r.seatTypeId,
				courses: ordersOf(state.courseLines[id] ?? []),
				durationMinutes: (r.endMs - r.startMs) / MINUTE,
				isPrivateHire: r.isPrivateHire,
				override,
			},
			{ tableIds: to.tableIds, onConflict: "reject", range, skipsRules: !isRetimed },
		);
		draft.setSeats(id, to.tableIds, range, placement.allowOverlap);
		const isMoved = !sameTables(from.tableIds, to.tableIds);
		draft.update("reservations", id, {
			...(isRetimed ? { servicePeriodId: placement.servicePeriodId } : {}),
			...(override && draft.warnings.length > 0 ? { overrideReason: override } : {}),
			// 店が決めた卓から動いた。固定の印は、元の卓に居る間だけ意味がある
			...(isMoved && r.lockKind === "table" ? { lockKind: "none" as const, lockReason: null } : {}),
		});
		closeReseated(draft, id);
	}
}
