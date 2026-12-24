import { judgePlacement, slotsOf, type LedgerJudgement } from "@shared/domain/ledger/select";
import type { Slot } from "@shared/domain/availability";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import type { PreviewResult } from "../../../offline";
import { tableSetFor } from "../tableSet";
import { startMsOf, type BookingDraft } from "./draft";

type SeatDraft = Pick<BookingDraft, "partySize" | "minute" | "durationMinutes" | "tableId" | "seatTypeId" | "courses">;
type SlotDraft = Omit<SeatDraft, "minute" | "tableId">;

/** «入る / 短い時間なら入る / 入らない» */
export type SlotFit = "open" | "short" | "full";
export const fitOf = (slot: Pick<Slot, "isAvailable" | "shortStay">): SlotFit =>
	slot.isAvailable ? "open" : slot.shortStay ? "short" : "full";

export const queryOf = (draft: SlotDraft, nowMs: number, exceptId?: string) => ({
	nowMs,
	channel: "staff" as const,
	partySize: draft.partySize,
	seatTypeId: draft.seatTypeId,
	courses: draft.courses,
	durationMinutes: draft.durationMinutes,
	exceptId,
});

type Slots = ReturnType<typeof slotsOf>;
const lastSlots = new WeakMap<LedgerState, { key: string; slots: Slots }>();

/** 1 日分の空き。開くとき・表示・登録の直前に同じ条件で 3 回要るので、台帳ごとに最後の 1 つを覚えておく */
export function daySlots(state: LedgerState, query: ReturnType<typeof queryOf>): Slots {
	const key = JSON.stringify(query);
	const last = lastSlots.get(state);
	if (last?.key === key) return last.slots;
	const slots = slotsOf(state, query);
	lastSlots.set(state, { key, slots });
	return slots;
}

/** 入らないときの、別の入れ方 */
export type Alternative =
	| { kind: "time"; minute: number }
	| { kind: "stay"; durationMinutes: number }
	| { kind: "seat"; seatTypeId: string };

/** 時刻を先に選び直させないため、近い順に 4 つまで。並べるときは時刻の順 */
const NEARBY_COUNT = 4;

export type Placement = {
	slots: readonly Slot[];
	judged: LedgerJudgement;
	startMs: number;
	endMs: number;
	/** 店の人が卓を選んだときだけ。null は «おまかせ» */
	chosen: readonly string[] | null;
	alternatives: readonly Alternative[];
};

/** 人数・時刻・席から «どこに入るか・入らないなら何なら入るか» を 1 回で出す */
export function placementOf(state: LedgerState, draft: SeatDraft, nowMs: number, exceptId?: string): Placement {
	const query = queryOf(draft, nowMs, exceptId);
	const { slots } = daySlots(state, query);
	const startMs = startMsOf(state, draft.minute);
	const judged = judgePlacement(state, startMs, query);
	const range = { startMs, endMs: judged.endMs };
	const chosen = draft.tableId ? tableSetFor(state, draft.tableId, draft.partySize, range, exceptId) : null;
	return {
		slots,
		judged,
		startMs,
		endMs: judged.endMs,
		chosen,
		alternatives: judged.isAvailable ? [] : alternativesOf(state, draft, slots, judged, startMs, nowMs, exceptId),
	};
}

function alternativesOf(
	state: LedgerState,
	draft: SeatDraft,
	slots: readonly Slot[],
	judged: LedgerJudgement,
	startMs: number,
	nowMs: number,
	exceptId?: string,
): Alternative[] {
	const nearby = slots
		.filter((slot) => slot.isAvailable && slot.startMs !== startMs && slot.startMs >= nowMs)
		.sort((a, b) => Math.abs(a.startMs - startMs) - Math.abs(b.startMs - startMs))
		.slice(0, NEARBY_COUNT)
		.sort((a, b) => a.startMs - b.startMs)
		.map((slot): Alternative => ({ kind: "time", minute: slot.minute }));
	const stay: Alternative[] = judged.shortStay
		? [{ kind: "stay", durationMinutes: judged.shortStay.durationMinutes }]
		: [];
	// 席の種類を選んでいて入らないときは、ほかの席なら入るかを見る
	const seat = draft.seatTypeId
		? state.seatTypes
				.filter((type) => type.id !== draft.seatTypeId)
				.filter(
					(type) =>
						judgePlacement(state, startMs, queryOf({ ...draft, seatTypeId: type.id }, nowMs, exceptId)).isAvailable,
				)
				.map((type): Alternative => ({ kind: "seat", seatTypeId: type.id }))
		: [];
	return [...stay, ...seat, ...nearby];
}

/** 送ったあとに使う卓。空なら卓未定 */
export const seatsAfter = (preview: PreviewResult, id: string): readonly string[] =>
	preview.ok ? (preview.after.seats[id] ?? []).map((seat) => seat.tableId) : [];

/** 席を空けるために動く、ほかの予約 */
export function othersMoved(
	state: LedgerState,
	preview: PreviewResult,
	id: string,
): { row: Reservation; from: readonly string[]; to: readonly string[] }[] {
	if (!preview.ok) return [];
	const { after } = preview;
	return Object.values(state.reservations).flatMap((row) => {
		// 当てる前と後で同じ物を指していれば、触られていない
		if (row.id === id || after.seats[row.id] === state.seats[row.id]) return [];
		const from = (state.seats[row.id] ?? []).map((seat) => seat.tableId);
		const to = (after.seats[row.id] ?? []).map((seat) => seat.tableId);
		return from.join("|") === to.join("|") ? [] : [{ row, from, to }];
	});
}

/** 写しがこれより古ければ、残りの卓を信じて «入ります» と言わない */
const STALE_MS = 24 * 60 * 60_000;

/**
 * 切れている間に電話を受けたとき、お客様へ何と答えるか。
 * - confirm: ネットに出していない卓だけに入る。外から同じ卓が売れることは無いので、確定してよい
 * - tentative: 空きに余裕がある。仮で受け、だめなら折り返す
 * - callback: 残り 1 卓か、写しが古い。受けずに折り返す
 */
export type OfflineAnswer = "confirm" | "tentative" | "callback";
export function offlineAnswer(
	state: LedgerState,
	seating: { tableIds: readonly string[]; remainingTables: number },
	/** 台帳がいつの時点のものか */
	asOfMs: number | null,
	nowMs: number,
): OfflineAnswer {
	const isStale = asOfMs === null || nowMs - asOfMs > STALE_MS;
	if (isStale) return "callback";
	const isInHouse =
		seating.tableIds.length > 0 && seating.tableIds.every((id) => state.tables[id]?.isWebSellable === false);
	if (isInHouse) return "confirm";
	return seating.remainingTables >= 2 ? "tentative" : "callback";
}
