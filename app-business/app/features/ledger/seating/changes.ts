import type { LedgerCommand } from "@shared/domain/ledger/commands";
import type { LedgerReasonDetails } from "@shared/domain/ledger/reasons";
import { diffSinceReview, reservationsOfDay, snapshotOf, type SeatingChange } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";

/**
 * ほかの日へ移った予約は、この日の台帳に行が無い。
 * isFrozen は席割りを確定した日。この間に自動で移る予約は無く、席を空ける移動はスタッフが確認したもの（#2302）
 */
export type Change = SeatingChange & { row: Reservation | null; isFrozen: boolean };
export type ChangeKind = SeatingChange["kind"];

export function changesOfDay(state: LedgerState): Change[] {
	if (!state.day?.reviewedSnapshot) return [];
	return diffSinceReview(state).map((change) => ({
		...change,
		row: state.reservations[change.reservationId] ?? null,
		isFrozen: state.day?.state === "frozen",
	}));
}

/** 前に確かめたときから変わっていない予約の数 */
export const unchangedCount = (state: LedgerState, changes: readonly Change[]) =>
	Object.keys(snapshotOf(state)).length - changes.filter((change) => change.to !== null).length;

export type Why =
	| "whyStaff"
	| "whyRequested"
	| "whyAuto"
	| "whyConfirmed"
	| "whyGuestCancel"
	| "whyStoreCancel"
	| "whyMediaCancel"
	| "whyExpired"
	| "whyNoShow"
	| "whyOtherDay"
	| "whyDeleted"
	| "whyParty"
	| "whyTime"
	| "whyNone";

/** なぜ変わったか。1 行で言えることだけ。細かい経緯は予約の «変更履歴» にある */
export function whyOf({ kind, row, from, to, isFrozen }: Change): Why {
	if (!row) return "whyOtherDay";
	if (kind === "removed") {
		if (row.status === "no_show") return "whyNoShow";
		if (row.status === "deleted") return "whyDeleted";
		const by = {
			guest: "whyGuestCancel",
			store: "whyStoreCancel",
			media: "whyMediaCancel",
			system: "whyExpired",
		} as const;
		return row.cancelledBy ? by[row.cancelledBy] : "whyNone";
	}
	if (kind === "moved" && from && to) {
		// 人数や時刻が変わった組は、それに合う卓へ移っている
		if (from.partySize !== to.partySize) return "whyParty";
		if (from.startMs !== to.startMs) return "whyTime";
		if (row.lockReason === "requested") return "whyRequested";
		if (row.lockReason === "moved_by_staff") return "whyStaff";
		return isFrozen ? "whyConfirmed" : "whyAuto";
	}
	return "whyNone";
}

export type ChangeLabel = ChangeKind | "other_day" | "no_show" | "deleted";

/** 画面に出す種別。この日の席割りから無くなった予約を、全部 «取消» と呼ぶと、別の日へ移しただけの客を断った客と取り違える */
export function labelOf(kind: ChangeKind, row: Reservation | null | undefined): ChangeLabel {
	if (kind !== "removed") return kind;
	if (!row) return "other_day";
	return row.status === "no_show" || row.status === "deleted" ? row.status : "removed";
}

/** 1 件だけ、前に確かめたときの席・時刻・人数に戻す操作。戻せない物は空 */
export function revertOf({ kind, row, from, to }: Change): LedgerCommand[] {
	if (!row || !from) return [];
	if (kind === "removed") {
		if (row.status === "cancelled") return [{ type: "reservation.action", id: row.id, action: "restore" }];
		return row.status === "no_show" ? [{ type: "reservation.action", id: row.id, action: "undo_no_show" }] : [];
	}
	// もう席に着いている組は動かせない
	if (!to || row.status === "seated" || row.status === "paid") return [];
	const commands: LedgerCommand[] = [];
	const isSameSeat = from.tableIds.join("|") === to.tableIds.join("|");
	if (from.partySize !== to.partySize || (isSameSeat && from.startMs !== to.startMs)) {
		commands.push({
			type: "reservation.update",
			id: row.id,
			changes: {
				...(from.partySize !== to.partySize && { partySize: from.partySize }),
				...(isSameSeat && from.startMs !== to.startMs && { startMs: from.startMs }),
			},
		});
	}
	if (!isSameSeat) {
		commands.push(
			from.tableIds.length === 0
				? { type: "seating.unassign", reservationId: row.id }
				: {
						type: "seating.assign",
						reservationId: row.id,
						tableIds: from.tableIds,
						...(from.startMs !== to.startMs && { startMs: from.startMs }),
					},
		);
	}
	return commands;
}

/** 前の卓を使っていて «戻す» を断る予約。先にこの予約を変更しないと戻せない */
export const blockerOf = (reason: { code: string; details?: object }): string | null =>
	reason.code === "table_occupied"
		? ((reason.details as LedgerReasonDetails["table_occupied"]).reservationIds[0] ?? null)
		: null;

export type SplitCard = {
	reservationId: string;
	laneIndex: number;
	/** 何人かで分け合う卓（カウンターなど）では、同じ時刻の札を縦に並べる */
	row: number;
	startMs: number;
	endMs: number;
	partySize: number;
	/** null = 変わっていない（薄く置く） */
	kind: ChangeKind | null;
};
export type SplitLane = {
	/** null = 卓未定 */
	tableId: string | null;
	rows: number;
};
export type Split = {
	id: string;
	name: string;
	startMs: number;
	endMs: number;
	lanes: readonly SplitLane[];
	before: readonly SplitCard[];
	after: readonly SplitCard[];
};

const HALF_HOUR = 30 * 60_000;

/**
 * 前と後を左右に並べるための形。変わった予約が触れた卓だけを、営業の時間帯ごとに出す
 * （39 件が同じままの表を 2 枚並べても、どこを見ればよいか分からない）。
 */
export function splitsOf(state: LedgerState, changes: readonly Change[]): Split[] {
	const reviewed = state.day?.reviewedSnapshot ?? {};
	const current = snapshotOf(state);
	const kinds = new Map(changes.map((change) => [change.reservationId, change.kind]));
	const lengthOf = (id: string) => {
		const row = state.reservations[id];
		return row ? row.endMs - row.startMs : 120 * 60_000;
	};
	const startOf = (change: Change) => (change.to ?? change.from!).startMs;
	const byPeriod = new Map<string, Change[]>();
	for (const change of changes) {
		const id = change.row?.servicePeriodId ?? periodAt(state, startOf(change));
		byPeriod.set(id, [...(byPeriod.get(id) ?? []), change]);
	}
	return [...byPeriod].map(([id, own]) => {
		const tableIds = new Set(
			own.flatMap((change) => [...(change.from?.tableIds ?? []), ...(change.to?.tableIds ?? [])]),
		);
		const isLoose = own.some((change) => change.from?.tableIds.length === 0 || change.to?.tableIds.length === 0);
		const laneIds: (string | null)[] = [...tableIds]
			.filter((tableId) => state.tables[tableId])
			.sort((a, b) => state.tables[a]!.sortOrder - state.tables[b]!.sortOrder);
		if (isLoose) laneIds.unshift(null);
		const isStacked = (tableId: string | null) => tableId === null || state.tables[tableId]!.isShared;
		const cardsOf = (
			rows: Readonly<Record<string, { tableIds: readonly string[]; startMs: number; partySize: number }>>,
		): SplitCard[] => {
			const free = new Map<number, number[]>();
			return Object.entries(rows)
				.sort(([, a], [, b]) => a.startMs - b.startMs)
				.flatMap(([reservationId, row]) => {
					const kind = kinds.get(reservationId) ?? null;
					const endMs = row.startMs + lengthOf(reservationId);
					const seats = row.tableIds.length > 0 ? row.tableIds : [null];
					return seats.flatMap((tableId) => {
						const laneIndex = laneIds.indexOf(tableId);
						// 分け合う卓は、変わらない組まで並べると変わった組が埋もれる
						if (laneIndex < 0 || (!kind && isStacked(tableId))) return [];
						const ends = free.get(laneIndex) ?? [];
						const found = isStacked(tableId) ? ends.findIndex((end) => end <= row.startMs) : 0;
						const index = found < 0 ? ends.length : found;
						ends[index] = endMs;
						free.set(laneIndex, ends);
						return [
							{ reservationId, laneIndex, row: index, startMs: row.startMs, endMs, partySize: row.partySize, kind },
						];
					});
				});
		};
		const starts = own.flatMap((change) => [change.from?.startMs, change.to?.startMs].filter((ms) => ms !== undefined));
		const ends = own.flatMap((change) =>
			[change.from?.startMs, change.to?.startMs]
				.filter((ms) => ms !== undefined)
				.map((ms) => ms + lengthOf(change.reservationId)),
		);
		const startMs = Math.floor((Math.min(...starts) - HALF_HOUR) / HALF_HOUR) * HALF_HOUR;
		const endMs = Math.ceil((Math.max(...ends) + HALF_HOUR) / HALF_HOUR) * HALF_HOUR;
		const isShown = (card: SplitCard) => card.startMs < endMs && card.endMs > startMs;
		const before = cardsOf(reviewed).filter(isShown);
		const after = cardsOf(current).filter(isShown);
		const lanes = laneIds.map((tableId, laneIndex) => ({
			tableId,
			rows: Math.max(
				1,
				...[...before, ...after].filter((card) => card.laneIndex === laneIndex).map((card) => card.row + 1),
			),
		}));
		return {
			id,
			name: state.periods.find((period) => period.id === id)?.name ?? "",
			startMs,
			endMs,
			lanes,
			before,
			after,
		};
	});
}

const periodAt = (state: LedgerState, ms: number): string => {
	const near = reservationsOfDay(state)
		.filter((row) => row.servicePeriodId)
		.sort((a, b) => Math.abs(a.startMs - ms) - Math.abs(b.startMs - ms))[0];
	return near?.servicePeriodId ?? "";
};
