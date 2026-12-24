/**
 * #2194 自動配席の案を作る。
 *
 * 【設計】案は «seating.apply_plan» という操作 1 つで返し、当てるのは decide に任せる。
 * 案を作ってから当てるまでの間に誰かが卓を動かしていれば、decide が古い案として断る。
 * 並べ替えて «きれいにする» ための移動はしない。店が見る変更が増えるだけで、受けられる数は増えないため。
 */
import { SeatingPlan } from "../seating";
import type { SeatingApplyPlan } from "./commands";
import { buildPlan, judgePlacement, occupiedRange, reservationsOfDay, seatTypeWish, tableIdsOf } from "./select";
import type { RejectReason } from "../availability";
import type { LedgerState, Reservation } from "./types";

export type SeatingProposal = {
	/** そのまま decide に渡せる。変えるものが無ければ null */
	command: SeatingApplyPlan | null;
	/** どうしても卓が決まらなかった予約と、その理由 */
	unplaced: readonly { reservationId: string; reason: RejectReason }[];
};

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** 未配置の予約に卓を割り当てる。空きに入れ、入らなければ動かしてよい予約を最小の数だけ動かす */
export function proposeSeating(state: LedgerState, nowMs: number): SeatingProposal {
	const waiting = reservationsOfDay(state)
		.filter((r) => r.isUnassigned && !r.isPrivateHire && r.status !== "seated" && r.status !== "paid")
		// 行き先の少ない順: 席の種類を選んだ予約 → 大きい組 → 早い時刻
		.sort(
			(a, b) =>
				Number(b.seatTypeId !== null) - Number(a.seatTypeId !== null) ||
				b.partySize - a.partySize ||
				a.startMs - b.startMs ||
				compare(a.id, b.id),
		);
	if (waiting.length === 0) return { command: null, unplaced: [] };
	const { plan } = buildPlan(state, { nowMs });
	const unplaced: { reservationId: string; reason: RejectReason }[] = [];
	const touched = new Set<string>();
	for (const r of waiting) {
		const item = itemOf(state, r);
		const placed = plan.tryPlace(item);
		if (!placed.ok) {
			unplaced.push({ reservationId: r.id, reason: placed.reason === "no_table_for_party" ? placed.reason : "full" });
			continue;
		}
		plan.apply(item, placed);
		touched.add(r.id);
		for (const move of placed.moves) touched.add(move.bookingId);
	}
	const moves = movesOf(state, plan, touched);
	return { command: moves.length > 0 ? { type: "seating.apply_plan", moves } : null, unplaced };
}

function itemOf(state: LedgerState, r: Reservation) {
	const range = occupiedRange(state, r);
	return {
		id: r.id,
		partySize: r.partySize,
		startMs: range.startMs,
		endMs: range.endMs + state.settings.turnoverMinutes * 60_000,
		seatTypeId: seatTypeWish(state, r),
		isFixed: false,
	};
}

function movesOf(state: LedgerState, plan: SeatingPlan, touched: ReadonlySet<string>): SeatingApplyPlan["moves"] {
	return [...touched]
		.sort(compare)
		.map((id) => ({ reservationId: id, from: tableIdsOf(state, id), to: plan.assignmentOf(id)! }))
		.filter((move) => move.from.join("|") !== move.to.join("|"));
}

/** 卓が決まらない予約に添える «◯分までなら入る» の長さ */
export function shortStayFor(state: LedgerState, r: Reservation, nowMs: number) {
	const { shortStay } = judgePlacement(state, r.startMs, {
		nowMs,
		channel: "staff",
		partySize: r.partySize,
		seatTypeId: r.seatTypeId,
		exceptId: r.id,
		keepsStart: true,
	});
	return shortStay && { durationMinutes: shortStay.durationMinutes, endMs: shortStay.endMs };
}
