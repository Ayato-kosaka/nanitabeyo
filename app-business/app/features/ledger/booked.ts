import { reservationsOfDay } from "@shared/domain/ledger/select";
import type { LedgerState } from "@shared/domain/ledger/types";

/**
 * 上の帯に出す «今日の入り»。これから来る組と、もう来た組の合計。
 * 締めの集計（summarizeDay）は «来た組» だけを数えるので、開店前に見ると 0 組になる。
 */
export function bookedOf(state: LedgerState): { groups: number; covers: number } {
	const rows = reservationsOfDay(state).filter((row) =>
		["requested", "confirmed", "seated", "paid", "left"].includes(row.status),
	);
	return { groups: rows.length, covers: rows.reduce((sum, row) => sum + row.partySize, 0) };
}
