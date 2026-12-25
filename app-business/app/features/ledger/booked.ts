import { headcountOf, isBooked, isWalkIn, type Headcount } from "@shared/domain/ledger/calendar";
import { diffSinceReview, reservationsOfDay } from "@shared/domain/ledger/select";
import type { LedgerState } from "@shared/domain/ledger/types";

/**
 * その日の予約の組数と人数。来店前と来店済みの合計。ウォークインは walkIns に分ける。
 * 締めの集計（summarizeDay）は来店済みの組だけを数えるので、開店前に見ると 0 組になる。
 */
export function bookedOf(state: LedgerState): Headcount & { walkIns: Headcount } {
	const rows = reservationsOfDay(state).filter((row) => isBooked(row.status));
	return {
		...headcountOf(rows.filter((row) => !isWalkIn(row))),
		walkIns: headcountOf(rows.filter(isWalkIn)),
	};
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
