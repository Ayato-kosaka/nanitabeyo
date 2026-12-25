import type { RejectReason, Slot } from "@shared/domain/availability";
import { activeTables, minuteOf, reservationsOfDay, slotsOf } from "@shared/domain/ledger/select";
import type { LedgerSeatType, LedgerState } from "@shared/domain/ledger/types";
import { isOccupying } from "@shared/domain/reservationStatus";

/** 表の 1 マス。remaining は席を動かさずに使える卓の数 */
export type Cell = {
	isAvailable: boolean;
	remaining: number;
	reason: RejectReason | null;
	/** この席種だけ、ネット受付を停止している */
	isWebStopped: boolean;
};
export type AvailabilityRow = {
	minute: number;
	periodId: string;
	groups: number;
	covers: number;
	/** ネット予約で受け付けない理由。受付中なら null */
	webReason: RejectReason | null;
	/** 先頭が全席、続けて席種ごと（columns の順） */
	cells: readonly Cell[];
};
export type AvailabilityGrid = {
	columns: readonly { id: string | null; name: string | null }[];
	rows: readonly AvailabilityRow[];
	dayReason: RejectReason | null;
};

export type AvailabilityInput = { nowMs: number; partySize: number };

/** 卓が 1 つも無い席種の列は出さない。1 種類しか無い店では «全席» と同じなので、列を分けない */
export function seatTypesInUse(state: LedgerState): LedgerSeatType[] {
	const used = new Set(activeTables(state).map((table) => table.seatTypeId));
	const types = state.seatTypes.filter((type) => used.has(type.id)).sort((a, b) => a.sortOrder - b.sortOrder);
	return types.length > 1 ? types : [];
}

const cellOf = (slot: Slot | undefined, isWebStopped: boolean): Cell =>
	slot
		? { isAvailable: slot.isAvailable, remaining: slot.remainingTables, reason: slot.reason, isWebStopped }
		: { isAvailable: false, remaining: 0, reason: "outside_hours", isWebStopped };

/**
 * 時刻 × 席種の空き。席の数は店舗で受けるとき（電話・店頭）の判定、ネット受付の可否はお客様の予約ページの判定。
 * 2 つを分けるのは、ネットの締切を過ぎた時刻でも、電話では席があるかを答えるため。
 */
export function availabilityGrid(state: LedgerState, input: AvailabilityInput): AvailabilityGrid {
	const columns = [
		{ id: null, name: null },
		...seatTypesInUse(state).map((type) => ({ id: type.id, name: type.name })),
	];
	const slotsBy = (channel: "staff" | "web") =>
		columns.map(({ id }) => {
			const result = slotsOf(state, { ...input, channel, seatTypeId: id });
			return { ...result, byMinute: new Map(result.slots.map((slot) => [slot.minute, slot])) };
		});
	const seats = slotsBy("staff");
	const web = slotsBy("web");
	const slots = seats[0]!.slots;
	const booked = new Map<number, { groups: number; covers: number }>();
	const starts = slots.map((slot) => slot.minute);
	for (const row of reservationsOfDay(state)) {
		if (!isOccupying(row.status)) continue;
		const minute = minuteOf(state, row.startMs);
		// 刻みに合わない時刻の予約は、その直前の行に数える
		const start = starts.filter((one) => one <= minute).at(-1);
		if (start === undefined) continue;
		const sum = booked.get(start) ?? { groups: 0, covers: 0 };
		booked.set(start, { groups: sum.groups + 1, covers: sum.covers + row.partySize });
	}
	return {
		columns,
		dayReason: seats[0]!.dayReason,
		rows: slots
			// 過ぎた時刻は、受けられないことが決まっている
			.filter((slot) => slot.startMs > input.nowMs)
			.map((slot) => {
				const webSlot = web[0]!.byMinute.get(slot.minute);
				const webReason = webSlot ? webSlot.reason : (web[0]!.dayReason ?? "web_closed");
				return {
					minute: slot.minute,
					periodId: slot.servicePeriodId,
					...(booked.get(slot.minute) ?? { groups: 0, covers: 0 }),
					webReason: webSlot?.isAvailable ? null : webReason,
					cells: seats.map(({ byMinute }, index) =>
						cellOf(
							byMinute.get(slot.minute),
							// 店舗全体の停止は «ネット受付» の列に出ている。席種の列では繰り返さない
							webReason !== "web_closed" && web[index]!.byMinute.get(slot.minute)?.reason === "web_closed",
						),
					),
				};
			}),
	};
}
