import type { MoveProposal } from "@shared/domain/availability";
import type { Mutation } from "@shared/contracts/ledger";
import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { decide } from "@shared/domain/ledger/decide";
import { slotsOf } from "@shared/domain/ledger/select";
import type { LedgerState } from "@shared/domain/ledger/types";
import { ledgerOf } from "./store";
import { TODAY } from "./test";

/** 台帳を開く時刻（FakeStore の時計と同じ）。確定後に席を移せるのは、来店の 60 分前までの予約 */
const NOW_MS = Date.parse(`${TODAY}T19:10:00+09:00`);

/** その操作の後の台帳。断られたら null */
export function after(state: LedgerState, command: LedgerCommand): LedgerState | null {
	const result = decide(state, command, {
		nowMs: NOW_MS,
		actor: { kind: "staff", id: null, name: "厨房の端末" },
		channel: "staff",
		batchId: crypto.randomUUID(),
		newId: () => crypto.randomUUID(),
	});
	return result.ok ? result.state : null;
}
export const slotAt = (state: LedgerState, minute: number, partySize: number) =>
	slotsOf(state, { nowMs: NOW_MS, channel: "staff", partySize, proposesMoves: true }).slots.find(
		(slot) => slot.minute === minute,
	);

/** 「予約台帳の卓名」。画面と同じ順で並べる */
export const namesOf = (state: LedgerState, ids: readonly string[]) =>
	ids
		.map((id) => state.tables[id]!)
		.sort((a, b) => a.sortOrder - b.sortOrder)
		.map((table) => table.name)
		.join("+");

export type Movable = { state: LedgerState; minute: number; partySize: number; proposal: MoveProposal };
/** 配席を確定した満席に近い店舗で、1 組が取り消し、ほかの予約の席を移せば 4 名が入るようになった状態（#2302） */
export function movableLedger(isWanted: (found: Movable) => boolean = () => true, from = ledgerOf("many")): Movable {
	const frozen = after(from, { type: "day.freeze", override: "確認済み" })!;
	const coming = Object.values(frozen.reservations).filter(
		(row) => row.status === "confirmed" && row.startMs - NOW_MS > 60 * 60_000,
	);
	for (const row of coming) {
		const state = after(frozen, { type: "reservation.action", id: row.id, action: "cancel" });
		if (!state) continue;
		for (const partySize of [2, 4, 6]) {
			const { slots } = slotsOf(state, { nowMs: NOW_MS, channel: "staff", partySize, proposesMoves: true });
			for (const { minute, moveProposal: proposal } of slots) {
				if (!proposal) continue;
				const found = { state, minute, partySize, proposal };
				if (isWanted(found)) return found;
			}
		}
	}
	throw new Error("席を移せば入る時刻が無い");
}

type ReservationCreate = Extract<Mutation["command"], { type: "reservation.create" }>;
export type Contested = { state: LedgerState; minute: number; partySize: number; other: ReservationCreate };
/** 空席に見える時刻に、ほかの端末が予約（other）を入れると、席を移さないと入らなくなる状態（#2302） */
export function contestedLedger(): Contested {
	const { state } = movableLedger();
	const coming = Object.values(state.reservations).filter(
		(row) => row.status === "confirmed" && row.startMs - NOW_MS > 60 * 60_000,
	);
	for (const cancelled of [null, ...coming]) {
		const open = cancelled ? after(state, { type: "reservation.action", id: cancelled.id, action: "cancel" }) : state;
		if (!open) continue;
		for (const partySize of [2, 4, 6]) {
			const { slots } = slotsOf(open, { nowMs: NOW_MS, channel: "staff", partySize, proposesMoves: true });
			for (const { minute, startMs, isAvailable } of slots) {
				if (!isAvailable) continue;
				for (const taken of [partySize, 2, 4, 6]) {
					const other: ReservationCreate = {
						type: "reservation.create",
						id: crypto.randomUUID(),
						code: "OTHER1",
						source: "phone",
						startMs,
						partySize: taken,
						details: { guestName: "見本 次郎" },
					};
					const next = after(open, other);
					if (next && slotAt(next, minute, partySize)?.moveProposal) return { state: open, minute, partySize, other };
				}
			}
		}
	}
	throw new Error("ほかの端末の登録で、席の移動が必要になる時刻が無い");
}
