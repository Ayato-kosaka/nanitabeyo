import { decide } from "@shared/domain/ledger/decide";
import { slotsOf } from "@shared/domain/ledger/select";
import type { LedgerState, WaitlistEntry } from "@shared/domain/ledger/types";
import type { Slot } from "@shared/domain/availability";

/** この組より後ろは出さない。前の組の入り方しだいで変わり、当てにならない */
export const ESTIMATE_LIMIT = 8;

export type WaitEstimate = { kind: "now" } | { kind: "at"; ms: number } | { kind: "none" };

const isOpen = (entry: WaitlistEntry) => entry.status === "waiting" || entry.status === "notified";

export function queueOf(state: LedgerState): WaitlistEntry[] {
	return Object.values(state.waitlist)
		.filter((entry) => entry.kind === "walk_in" && isOpen(entry))
		.sort((a, b) => (a.ticketNo ?? 0) - (b.ticketNo ?? 0) || a.createdMs - b.createdMs);
}
export function cancellationsOf(state: LedgerState): WaitlistEntry[] {
	return Object.values(state.waitlist)
		.filter((entry) => entry.kind === "cancellation" && isOpen(entry))
		.sort((a, b) => a.createdMs - b.createdMs);
}
export function closedOf(state: LedgerState): WaitlistEntry[] {
	return Object.values(state.waitlist)
		.filter((entry) => !isOpen(entry))
		.sort((a, b) => b.createdMs - a.createdMs);
}

/**
 * 店頭の順番待ちが、何時ごろ席に着けるか。
 * 前の組から順に «その卓に入ったこと» にした台帳を作り、次の組をその台帳で調べる。台帳そのものは変えない。
 */
export function estimateWaits(
	state: LedgerState,
	queue: readonly WaitlistEntry[],
	nowMs: number,
): Map<string, WaitEstimate> {
	const found = new Map<string, WaitEstimate>();
	let next = state;
	let sequence = 0;
	const apply = (command: Parameters<typeof decide>[1]) =>
		decide(next, command, {
			nowMs,
			actor: { kind: "staff", id: null, name: null },
			channel: "staff",
			batchId: `estimate-${++sequence}`,
			newId: () => `estimate-${++sequence}`,
		});
	for (const entry of queue.slice(0, ESTIMATE_LIMIT)) {
		const id = `estimate-${entry.id}`;
		const base = { id, code: id, partySize: entry.partySize, seatTypeId: entry.seatTypeId };
		const seated = apply({ type: "walk_in.seat", ...base });
		if (seated.ok && (seated.state.seats[id]?.length ?? 0) > 0) {
			next = seated.state;
			found.set(entry.id, { kind: "now" });
			continue;
		}
		const slot = openSlots(next, entry, nowMs)[0];
		if (!slot) {
			found.set(entry.id, { kind: "none" });
			continue;
		}
		found.set(entry.id, { kind: "at", ms: slot.startMs });
		const held = apply({ type: "reservation.create", ...base, source: "staff", startMs: slot.startMs });
		if (held.ok) next = held.state;
	}
	return found;
}

/** 店頭の順番待ち全体の見込み */
export const waitsOf = (state: LedgerState, nowMs: number): Map<string, WaitEstimate> =>
	estimateWaits(state, queueOf(state), nowMs);

/** まだ案内していないキャンセル待ちの組ごとの、確保できる時刻 */
export const offersOf = (state: LedgerState, nowMs: number): Map<string, Slot[]> =>
	new Map(
		cancellationsOf(state)
			.filter((entry) => entry.status === "waiting")
			.map((entry) => [entry.id, openSlots(state, entry, nowMs)]),
	);

/** 1 組分の、確保できる時刻 */
export const offerOf = (state: LedgerState, id: string, nowMs: number): Slot[] => {
	const entry = state.waitlist[id];
	return entry ? openSlots(state, entry, nowMs) : [];
};

/** この組が入れる時刻。キャンセル待ちは、希望の時間帯の中だけ */
export function openSlots(state: LedgerState, entry: WaitlistEntry, nowMs: number): Slot[] {
	return slotsOf(state, {
		nowMs,
		channel: "staff",
		partySize: entry.partySize,
		seatTypeId: entry.seatTypeId,
	}).slots.filter(
		(slot) =>
			slot.isAvailable &&
			slot.startMs >= nowMs &&
			(entry.desiredFromMs === null || slot.startMs >= entry.desiredFromMs) &&
			(entry.desiredToMs === null || slot.startMs <= entry.desiredToMs),
	);
}
