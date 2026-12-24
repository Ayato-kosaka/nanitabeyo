import { conflictsAt } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";

/**
 * 1 つの卓を指したとき、実際に使う卓の組。1 卓で足りなければ、つなげて使う組を選ぶ
 * （空いている組 → 卓の少ない組 の順）。
 */
export function tableSetFor(
	state: LedgerState,
	tableId: string,
	partySize: number,
	range: { startMs: number; endMs: number },
	exceptId?: string,
): readonly string[] {
	const table = state.tables[tableId];
	if (!table || partySize <= table.maxParty) return [tableId];
	const except = new Set(exceptId ? [exceptId] : []);
	const groups = state.groups
		.filter((group) => group.tableIds.includes(tableId) && partySize <= group.maxParty)
		.sort((a, b) => a.tableIds.length - b.tableIds.length || a.priority - b.priority);
	const isFree = (ids: readonly string[]) => isOpen(state, ids, range, partySize, except);
	return groups.find((group) => isFree(group.tableIds))?.tableIds ?? groups[0]?.tableIds ?? [tableId];
}

function isOpen(
	state: LedgerState,
	tableIds: readonly string[],
	range: { startMs: number; endMs: number },
	partySize: number,
	except: ReadonlySet<string>,
): boolean {
	const found = conflictsAt(state, tableIds, range, partySize, except);
	return found.reservationIds.length === 0 && found.blockIds.length === 0;
}

/** 指を離す前に «置ける卓» だけ枠を濃くするための下見。最後の判定は台帳の規則（decide）がする */
export function canPlace(
	state: LedgerState,
	reservation: Reservation,
	tableId: string,
	range: { startMs: number; endMs: number },
): boolean {
	const tableIds = tableSetFor(state, tableId, reservation.partySize, range, reservation.id);
	const tables = tableIds.map((id) => state.tables[id]);
	if (tables.some((table) => !table?.isActive)) return false;
	const isCapable =
		tableIds.length > 1 || reservation.partySize <= (tables[0]?.maxParty ?? 0) || reservation.isPrivateHire;
	return isCapable && isOpen(state, tableIds, range, reservation.partySize, new Set([reservation.id]));
}

export const tableNames = (state: LedgerState, tableIds: readonly string[]) =>
	tableIds.map((id) => state.tables[id]?.name ?? "").join("+");
