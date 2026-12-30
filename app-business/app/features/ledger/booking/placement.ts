import { judgePlacement, overlapsRange, slotsOf, type LedgerJudgement } from "@shared/domain/ledger/select";
import type { MoveProposal, Slot } from "@shared/domain/availability";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import type { PreviewResult } from "../../../offline";
import { tableSetFor } from "../tableSet";
import { startMsOf, type BookingDraft } from "./draft";

type SeatDraft = Pick<BookingDraft, "partySize" | "minute" | "durationMinutes" | "tableId" | "seatTypeId" | "courses">;
type SlotDraft = Omit<SeatDraft, "minute" | "tableId">;

/**
 * «入る / ほかの予約の席を移せば入る / 短い時間なら入る / 入らない»。
 * 席の移動はお客様の滞在時間を変えないので、短い滞在より先に示す（#2302）
 */
export type SlotFit = "open" | "move" | "short" | "full";
export const fitOf = (slot: Pick<Slot, "isAvailable" | "shortStay" | "moveProposal">): SlotFit =>
	slot.isAvailable ? "open" : slot.moveProposal ? "move" : slot.shortStay ? "short" : "full";

export type AskOptions = {
	/** 変更している予約。自分の席を «使用中» と数えない */
	exceptId?: string;
	/** 席割りの確定後に、ほかの予約の席を移す案も調べるか。新しい予約の登録で、通信できている間だけ（#2302） */
	proposesMoves?: boolean;
};
export const queryOf = (draft: SlotDraft, nowMs: number, { exceptId, proposesMoves }: AskOptions = {}) => ({
	nowMs,
	channel: "staff" as const,
	partySize: draft.partySize,
	seatTypeId: draft.seatTypeId,
	courses: draft.courses,
	durationMinutes: draft.durationMinutes,
	exceptId,
	proposesMoves,
});

type Slots = ReturnType<typeof slotsOf>;
export type SlotQuery = ReturnType<typeof queryOf>;
const KEPT_COUNT = 8;
const keptSlots = new WeakMap<LedgerState, Map<string, Slots>>();

/** 計算の終わった 1 日分の空きを、台帳ごとに覚えておく。時刻が進むたびに条件が変わるため、新しい数件のみ残す */
export function keepSlots(state: LedgerState, query: SlotQuery, slots: Slots): void {
	const kept = keptSlots.get(state) ?? new Map<string, Slots>();
	kept.set(JSON.stringify(query), slots);
	if (kept.size > KEPT_COUNT) kept.delete(kept.keys().next().value!);
	keptSlots.set(state, kept);
}

/** 1 日分の空き。画面では先に useDaySlots で計算しておき、ここでは待たせない */
export function daySlots(state: LedgerState, query: SlotQuery): Slots {
	const kept = keptSlots.get(state)?.get(JSON.stringify(query));
	if (kept) return kept;
	const slots = slotsOf(state, query);
	keepSlots(state, query, slots);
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
	/** 入らない理由が、卓の決まっていない予約のために取っている席だけのとき、その組数。ほかの理由なら 0 */
	looseHeld: number;
};

/** 人数・時刻・席から «どこに入るか・入らないなら何なら入るか» を 1 回で出す */
export function placementOf(state: LedgerState, draft: SeatDraft, nowMs: number, options: AskOptions = {}): Placement {
	const { exceptId } = options;
	const query = queryOf(draft, nowMs, options);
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
		looseHeld: judged.isAvailable ? 0 : looseHeldOf(state, judged, startMs, query),
	};
}

/**
 * 卓の決まっていない予約があると、画面の卓には空きが見えるのに «満席» と答える（その予約のために席を取っておくため）。
 * それだけが理由かどうかは、その予約が無い場合を判定して確かめる
 */
function looseHeldOf(state: LedgerState, judged: LedgerJudgement, startMs: number, query: SlotQuery): number {
	const gapMs = state.settings.turnoverMinutes * 60_000;
	const held = [...judged.virtualIds].filter((id) =>
		overlapsRange(state.reservations[id]!, { startMs: startMs - gapMs, endMs: judged.endMs + gapMs }),
	);
	if (held.length === 0) return 0;
	const reservations = Object.fromEntries(Object.entries(state.reservations).filter(([id]) => !held.includes(id)));
	return judgePlacement({ ...state, reservations }, startMs, query).isAvailable ? held.length : 0;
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
						judgePlacement(state, startMs, queryOf({ ...draft, seatTypeId: type.id }, nowMs, { exceptId })).isAvailable,
				)
				.map((type): Alternative => ({ kind: "seat", seatTypeId: type.id }))
		: [];
	return [...stay, ...seat, ...nearby];
}

/** 送ったあとに使う卓。空なら卓未定 */
export const seatsAfter = (preview: PreviewResult, id: string): readonly string[] =>
	preview.ok ? (preview.after.seats[id] ?? []).map((seat) => seat.tableId) : [];

/** 席割りの確定後で、スタッフが確認すれば受けられる席の移動（#2302）。確認が要らないとき・移しても入らないときは null */
export const proposalOf = (preview: PreviewResult): MoveProposal | null =>
	!preview.ok && preview.reason.code === "moves_unconfirmed" ? preview.reason.details.moveProposal : null;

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
