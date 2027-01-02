/**
 * #2194 席への操作（割り当て・入れ替え・固定・案の適用・卓のブロック・担当）。
 */
import { isOccupying } from "../reservationStatus";
import type {
	BlockAdd,
	BlockRemove,
	SeatingApplyPlan,
	SeatingAssign,
	SeatingLock,
	SeatingSwap,
	SeatingUnassign,
	SectionSet,
} from "./commands";
import { AUTO_ASSIGN_ACTOR, type Draft } from "./draft";
import { applyMoves, placeOn, suggestMoves } from "./placement";
import { reject } from "./reasons";
import { checkOwnDay, reschedule } from "./reservation";
import { conflictsAt, isAutoMovable, isReleasable, occupiedRange, overlapsRange, seatsOf, tableIdsOf } from "./select";
import { closeReseated } from "./settled";
import type { Reservation, TableBlock } from "./types";

const sameTables = (a: readonly string[], b: readonly string[]) => [...a].sort().join("|") === [...b].sort().join("|");

function occupying(draft: Draft, id: string): Reservation {
	const r = draft.reservation(id);
	if (!isOccupying(r.status)) reject("not_editable", { status: r.status, field: "tableIds" });
	return r;
}
/** 店の人が動かした卓は、自動配席に戻されないように固定する */
const isManual = (draft: Draft) => draft.isStaff && draft.ctx.actor.kind !== "auto_assign";

export function assignTables(draft: Draft, command: SeatingAssign): void {
	const r = occupying(draft, command.reservationId);
	const { state } = draft;
	const from = tableIdsOf(state, r.id);
	const isRetimed = command.startMs !== undefined && command.startMs !== r.startMs;
	const isSeated = r.status === "seated" || r.status === "paid";
	draft.mark("reservation", r.id, from.length === 0 ? "table_assigned" : "table_moved");
	if (isRetimed) {
		reschedule(
			draft,
			r.id,
			{ startMs: command.startMs },
			{ override: command.override ?? null, tableIds: command.tableIds, onConflict: command.onConflict },
		);
	} else {
		checkOwnDay(draft, r);
		const planned = { startMs: r.startMs, endMs: r.endMs };
		const current = from.length > 0 ? occupiedRange(state, r) : planned;
		// 座っている客の席移動は、移った時刻から新しい卓を使う
		const isMoving = isSeated && !sameTables(from, command.tableIds);
		const startMs = isMoving
			? Math.min(Math.max(current.startMs, draft.occurredMs), current.endMs - 1)
			: current.startMs;
		const range = { startMs, endMs: current.endMs };
		const placement = placeOn(
			draft,
			{
				id: r.id,
				startMs: r.startMs,
				partySize: r.partySize,
				seatTypeId: r.seatTypeId,
				courses: [],
				durationMinutes: null,
				isPrivateHire: r.isPrivateHire,
				override: command.override ?? null,
				isLenient: isSeated,
			},
			{ tableIds: command.tableIds, onConflict: command.onConflict ?? "reject", range, skipsRules: true },
		);
		draft.setSeats(r.id, command.tableIds, range, placement.allowOverlap);
	}
	const shouldLock = command.lock ?? isManual(draft);
	if (shouldLock) draft.update("reservations", r.id, { lockKind: "table", lockReason: "moved_by_staff" });
	else if (r.lockKind === "table") draft.update("reservations", r.id, { lockKind: "none", lockReason: null });
	closeReseated(draft, r.id);
}

export function swapTables(draft: Draft, command: SeatingSwap): void {
	const [first, second] = command.reservationIds.map((id) => occupying(draft, id));
	if (first.id === second.id) reject("invalid_input", { field: "reservationIds" });
	checkOwnDay(draft, first);
	checkOwnDay(draft, second);
	const { state } = draft;
	const tables = { [first.id]: tableIdsOf(state, first.id), [second.id]: tableIdsOf(state, second.id) };
	if (tables[first.id].length === 0 || tables[second.id].length === 0) reject("table_required", {});
	const ranges = { [first.id]: occupiedRange(state, first), [second.id]: occupiedRange(state, second) };
	// 先に両方とも立ってもらう。片方ずつ置くと、相手がまだ座っている卓とぶつかる
	draft.setSeats(first.id, []);
	draft.setSeats(second.id, []);
	for (const [r, other] of [
		[first, second],
		[second, first],
	]) {
		const isSeated = r.status === "seated" || r.status === "paid";
		const placement = placeOn(
			draft,
			{
				id: r.id,
				startMs: r.startMs,
				partySize: r.partySize,
				seatTypeId: r.seatTypeId,
				courses: [],
				durationMinutes: null,
				isPrivateHire: r.isPrivateHire,
				override: command.override ?? null,
				isLenient: isSeated,
			},
			{
				tableIds: tables[other.id],
				onConflict: command.onConflict ?? "reject",
				range: ranges[r.id],
				skipsRules: true,
			},
		);
		draft.setSeats(r.id, tables[other.id], ranges[r.id], placement.allowOverlap);
		draft.mark("reservation", r.id, "table_moved");
		if (isManual(draft)) draft.update("reservations", r.id, { lockKind: "table", lockReason: "moved_by_staff" });
	}
}

export function unassignTables(draft: Draft, command: SeatingUnassign): void {
	const r = occupying(draft, command.reservationId);
	checkOwnDay(draft, r);
	if (r.status === "seated" || r.status === "paid") reject("not_editable", { status: r.status, field: "tableIds" });
	draft.mark("reservation", r.id, "table_unassigned");
	draft.setSeats(r.id, []);
	if (r.lockKind === "table") draft.update("reservations", r.id, { lockKind: "none", lockReason: null });
}

export function lockTables(draft: Draft, command: SeatingLock): void {
	const r = occupying(draft, command.reservationId);
	if (command.lock === "table" && tableIdsOf(draft.state, r.id).length === 0) reject("table_required", {});
	draft.mark("reservation", r.id, command.lock === "none" ? "unlocked" : "locked");
	draft.update("reservations", r.id, {
		lockKind: command.lock,
		lockReason: command.lock === "none" ? null : "requested",
	});
}

/** 自動配席の案をまとめて当てる。1 件でも前提が変わっていれば、どれも当てない */
export function applyPlan(draft: Draft, command: SeatingApplyPlan): void {
	const { state, ctx } = draft;
	const stale: string[] = [];
	for (const move of command.moves) {
		const r = state.reservations[move.reservationId];
		const isMovable = r && isOccupying(r.status) && isReleasable(state, r);
		if (!isMovable || !sameTables(tableIdsOf(state, move.reservationId), move.from)) stale.push(move.reservationId);
		else if (move.from.length > 0 && !isAutoMovable(state, r, ctx.nowMs) && !isManual(draft)) {
			stale.push(move.reservationId);
		}
	}
	if (stale.length > 0) reject("plan_stale", { reservationIds: stale });
	const ranges = new Map(
		command.moves.map((m) => [m.reservationId, occupiedRange(state, state.reservations[m.reservationId])]),
	);
	for (const move of command.moves) draft.setSeats(move.reservationId, []);
	for (const move of command.moves) {
		const r = draft.reservation(move.reservationId);
		const range = ranges.get(r.id)!;
		const inactive = move.to.filter((id) => !draft.state.tables[id]?.isActive);
		if (inactive.length > 0) reject("table_inactive", { tableIds: inactive });
		const found = conflictsAt(draft.state, move.to, range, r.partySize, new Set([r.id]));
		if (found.reservationIds.length > 0 || found.blockIds.length > 0) {
			reject("plan_stale", { reservationIds: [r.id, ...found.reservationIds] });
		}
		draft.setSeats(r.id, move.to, range);
		draft.mark("reservation", r.id, move.from.length === 0 ? "table_assigned" : "table_moved", AUTO_ASSIGN_ACTOR);
		closeReseated(draft, r.id);
	}
}

export function addBlocks(draft: Draft, command: BlockAdd): void {
	const { state, ctx } = draft;
	const blocks: TableBlock[] = command.blocks.map((input) => {
		if (state.blocks[input.id]) reject("already_exists", { entity: "table_block", id: input.id });
		if (input.tableId !== null && !state.tables[input.tableId]) {
			reject("not_found", { entity: "table", id: input.tableId });
		}
		if (!Number.isFinite(input.startMs) || !(input.startMs < input.endMs)) reject("invalid_input", { field: "endMs" });
		return { ...input, seriesId: command.seriesId ?? null, reason: command.reason ?? null };
	});
	const hits = new Map<string, { r: Reservation; tableIds: readonly string[] }>();
	for (const block of blocks) {
		for (const r of Object.values(state.reservations)) {
			if (!isOccupying(r.status)) continue;
			const seats = seatsOf(state, r.id).filter(
				(seat) => (block.tableId === null || seat.tableId === block.tableId) && overlapsRange(seat, block),
			);
			if (seats.length > 0) hits.set(r.id, { r, tableIds: tableIdsOf(state, r.id) });
		}
	}
	const reservationIds = [...hits.keys()].sort();
	const onConflict = command.onConflict ?? (ctx.isReplay ? "force" : "reject");
	if (reservationIds.length > 0 && onConflict === "reject") reject("blocks_reservations", { reservationIds });
	for (const block of blocks) draft.insert("table_blocks", block);
	if (reservationIds.length === 0) return;
	if (onConflict === "overlap") return draft.warn("blocks_reservations", { reservationIds });

	const moved = moveAway(draft, reservationIds);
	if (moved.length === reservationIds.length) return;
	const left = reservationIds.filter((id) => !moved.includes(id));
	if (onConflict === "displace") reject("not_movable", { reservationIds: left });
	draft.warn("blocks_reservations", { reservationIds: left });
	for (const id of left) draft.notify("overlap", id, { code: "table_blocked", reservationIds: [id] });
}

/** ブロックした卓に居る予約を、1 組ずつ別の卓へ移す。移せた予約の ID を返す */
function moveAway(draft: Draft, reservationIds: readonly string[]): string[] {
	const moved: string[] = [];
	const byParty = [...reservationIds].sort((a, b) => draft.reservation(b).partySize - draft.reservation(a).partySize);
	for (const id of byParty) {
		const r = draft.reservation(id);
		if (!isReleasable(draft.state, r)) continue;
		// «誰も使わない押さえ» とぶつかったことにして、行き先だけを求める
		const moves = suggestMoves(draft.state, draft.ctx.nowMs, "", [], occupiedRange(draft.state, r), [id]);
		if (!moves || moves.length === 0) continue;
		applyMoves(draft, moves);
		moved.push(id);
	}
	return moved;
}

export function removeBlocks(draft: Draft, command: BlockRemove): void {
	for (const id of command.ids) {
		if (!draft.state.blocks[id]) reject("not_found", { entity: "table_block", id });
		draft.remove("table_blocks", id);
	}
}

/** 担当の卓。1 つの卓は、同じ時間帯では 1 人の担当 */
export function setSection(draft: Draft, command: SectionSet): void {
	const { state } = draft;
	const tableIds = [...new Set(command.tableIds)];
	for (const id of tableIds) if (!state.tables[id]) reject("not_found", { entity: "table", id });
	for (const other of Object.values(state.sections)) {
		if (other.id === command.id || other.servicePeriodId !== command.servicePeriodId) continue;
		if (other.staffId === command.staffId) {
			draft.remove("staff_sections", other.id);
			continue;
		}
		const rest = other.tableIds.filter((id) => !tableIds.includes(id));
		if (rest.length === other.tableIds.length) continue;
		if (rest.length === 0) draft.remove("staff_sections", other.id);
		else draft.update("staff_sections", other.id, { tableIds: rest });
	}
	if (tableIds.length === 0) {
		if (state.sections[command.id]) draft.remove("staff_sections", command.id);
		return;
	}
	const set = { staffId: command.staffId, servicePeriodId: command.servicePeriodId, tableIds };
	if (state.sections[command.id]) draft.update("staff_sections", command.id, set);
	else draft.insert("staff_sections", { id: command.id, serviceDate: state.serviceDate, ...set });
}
