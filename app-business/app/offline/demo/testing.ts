import type { MoveProposal } from "@shared/domain/availability";
import { conflictsAt, slotsOf } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { canPlace } from "../../features/ledger/tableSet";

/** 試験のときだけ使う «探す» 道具。お試しの店の予約は日付で変わるので、卓の名前を決め打ちにしない */
const QUARTER = 15 * 60_000;

/** 2 名が 2 時間すわれる空きの卓が 2 つある、いちばん早い時刻 */
export function findRoom(state: LedgerState, nowMs: number): { startMs: number; tableIds: [string, string] } {
	for (let startMs = Math.ceil(nowMs / QUARTER + 2) * QUARTER; startMs < nowMs + 4 * 3_600_000; startMs += QUARTER) {
		const range = { startMs, endMs: startMs + 2 * 3_600_000 };
		const free = Object.values(state.tables)
			.filter((table) => !table.isShared && table.minParty <= 2 && table.maxParty >= 2)
			.filter((table) => {
				const found = conflictsAt(state, [table.id], range, 2, new Set());
				return found.reservationIds.length === 0 && found.blockIds.length === 0;
			});
		if (free.length >= 2) return { startMs, tableIds: [free[0]!.id, free[1]!.id] };
	}
	throw new Error("空いている卓が 2 つある時刻が無い");
}

/** これから来る 1 卓の予約と、同じ時刻のまま動かせる卓・ふさがっている卓 */
export function findMovable(state: LedgerState, nowMs: number): { row: Reservation; free: string; taken: string } {
	for (const row of Object.values(state.reservations)) {
		if (row.status !== "confirmed" || row.startMs < nowMs || row.lockKind !== "none") continue;
		const [seat, ...rest] = state.seats[row.id] ?? [];
		if (!seat || rest.length > 0) continue;
		const others = Object.values(state.tables).filter(
			(table) => table.id !== seat.tableId && !table.isShared && table.maxParty >= row.partySize,
		);
		const free = others.find((table) => canPlace(state, row, table.id, row));
		const taken = others.find((table) => !canPlace(state, row, table.id, row));
		if (free && taken) return { row, free: free.id, taken: taken.id };
	}
	throw new Error("動かせる予約が無い");
}

/** 席割りの確定後で、ほかの予約の席を移せば入る時刻と人数（#2302） */
export function findMoveProposal(
	state: LedgerState,
	nowMs: number,
): { startMs: number; partySize: number; proposal: MoveProposal } {
	for (let partySize = 2; partySize <= 8; partySize++) {
		const { slots } = slotsOf(state, { nowMs, channel: "staff", partySize, proposesMoves: true });
		for (const { startMs, moveProposal: proposal } of slots) if (proposal) return { startMs, partySize, proposal };
	}
	throw new Error("席を移せば入る時刻が無い");
}
