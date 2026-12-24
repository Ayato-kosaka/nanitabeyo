import { isBooked } from "@shared/domain/ledger/calendar";
import { diffSinceReview, reservationsOfDay } from "@shared/domain/ledger/select";
import type { LedgerState } from "@shared/domain/ledger/types";

/**
 * 上の帯に出す «今日の入り»。これから来る組と、もう来た組の合計。
 * 締めの集計（summarizeDay）は «来た組» だけを数えるので、開店前に見ると 0 組になる。
 */
export function bookedOf(state: LedgerState): { groups: number; covers: number } {
	const rows = reservationsOfDay(state).filter((row) => isBooked(row.status));
	return { groups: rows.length, covers: rows.reduce((sum, row) => sum + row.partySize, 0) };
}

/** 席割りで手を入れる所。卓の決まっていない予約と、前に確かめたあとに変わった所 */
export function seatingTodo(state: LedgerState): { loose: number; changed: number; isWaiting: boolean } {
	return {
		loose: reservationsOfDay(state).filter(
			(row) => row.isUnassigned && ["hold", "requested", "confirmed"].includes(row.status),
		).length,
		// まだ 1 度も確かめていない日は、全部が «足された予約» になる。数えない
		changed: state.day?.reviewedSnapshot ? diffSinceReview(state).length : 0,
		isWaiting: state.day?.state === "awaiting_confirm",
	};
}
