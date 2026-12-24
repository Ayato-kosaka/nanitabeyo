import { reservationsOfDay, tableIdsOf } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { isOccupying } from "@shared/domain/reservationStatus";

export const PAPER_KINDS = ["front", "hall", "kitchen"] as const;
export type PaperKind = (typeof PAPER_KINDS)[number];

const isExpected = (row: Reservation) => isOccupying(row.status) || row.status === "requested";

/** 紙に載せる予約。取り消した予約と、もう帰った組は載せない。ホールは卓の並び順、ほかは時刻の順 */
export function paperRows(state: LedgerState, kind: PaperKind, periodId: string | null): Reservation[] {
	const order = (row: Reservation) =>
		Math.min(...tableIdsOf(state, row.id).map((id) => state.tables[id]?.sortOrder ?? Infinity), Infinity);
	return reservationsOfDay(state)
		.filter((row) => isExpected(row) && (periodId === null || row.servicePeriodId === periodId))
		.sort((a, b) => {
			// 卓が未定の組は、ホールの紙では先頭（どこへ案内するかを先に決める）
			const [left, right] = [order(a), order(b)].map((value) => (value === Infinity ? -1 : value)) as [number, number];
			return (kind === "hall" ? left - right : 0) || a.startMs - b.startMs || (a.id < b.id ? -1 : 1);
		});
}

export function paperTotals(state: LedgerState, rows: readonly Reservation[]) {
	const courses = new Map<string, number>();
	for (const row of rows) {
		for (const line of state.courseLines[row.id] ?? []) {
			courses.set(line.name, (courses.get(line.name) ?? 0) + line.quantity);
		}
	}
	return {
		groups: rows.length,
		covers: rows.reduce((sum, row) => sum + row.partySize, 0),
		allergies: rows.filter((row) => row.allergies.length > 0).length,
		courses: [...courses].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
	};
}
