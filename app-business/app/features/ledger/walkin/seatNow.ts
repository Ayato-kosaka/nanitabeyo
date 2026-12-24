import type { WalkInSeat } from "@shared/domain/ledger/commands";
import { activeTables, conflictsAt, judgePlacement, slotsOf } from "@shared/domain/ledger/select";
import type { LedgerState, WaitlistEntry } from "@shared/domain/ledger/types";
import { floorAt } from "../floor";
import { newReservationCode } from "../booking/newReservationCode";

const MINUTE = 60_000;
/** これより短い空きには案内しない */
export const MIN_STAY_MINUTES = 30;

export type SeatNowChoice = {
	key: string;
	tableIds: readonly string[];
	maxParty: number;
	/** open = 標準の利用時間まで空いている / short = 次の予約まで / shared = 使用中の卓の、空いている席 */
	kind: "open" | "short" | "shared";
	/** 次の予約の時刻（無ければ null） */
	nextMs: number | null;
	/** 次の予約までに使える分。kind が short のときの利用時間の上限 */
	minutes: number | null;
};

/** 予約なしの来店の、標準の利用時間 */
export function usualStayMinutes(state: LedgerState, partySize: number, nowMs: number): number {
	const startMs = Math.floor(nowMs / MINUTE) * MINUTE;
	const judged = judgePlacement(state, startMs, { nowMs, channel: "staff", partySize, isTableChosen: true });
	const minutes = Math.round((judged.endMs - startMs) / MINUTE);
	return minutes > 0 ? minutes : 120;
}

/**
 * 今すぐ案内できる卓。人数に合う小さい卓から並べる。
 * 重なりの判定は台帳の規則（conflictsAt）を使い、ここでは «次の予約まで何分あるか» を添えて並べ替えるだけ。
 */
export function seatNowChoices(
	state: LedgerState,
	{ partySize, stayMinutes, nowMs }: { partySize: number; stayMinutes: number; nowMs: number },
): SeatNowChoice[] {
	const startMs = Math.floor(nowMs / MINUTE) * MINUTE;
	const floor = new Map(floorAt(state, startMs).map((item) => [item.table.id, item]));
	const singles = activeTables(state)
		.filter((table) => partySize <= table.maxParty)
		.map((table) => ({ tableIds: [table.id] as readonly string[], maxParty: table.maxParty, order: table.sortOrder }));
	const groups = state.groups
		.filter((group) => partySize <= group.maxParty && group.tableIds.every((id) => state.tables[id]?.isActive))
		.map((group) => ({ tableIds: group.tableIds, maxParty: group.maxParty, order: 1000 + group.priority }));
	const isFree = (tableIds: readonly string[], minutes: number) => {
		const range = { startMs, endMs: startMs + minutes * MINUTE };
		const found = conflictsAt(state, tableIds, range, partySize, new Set());
		return found.reservationIds.length === 0 && found.blockIds.length === 0;
	};
	type Ranked = SeatNowChoice & { order: number };
	const choices = [...singles, ...groups].flatMap(({ tableIds, maxParty, order }): Ranked[] => {
		const items = tableIds.map((id) => floor.get(id)!);
		const nextMs = Math.min(...items.map((item) => item.next?.startMs ?? Number.POSITIVE_INFINITY));
		const base = {
			key: tableIds.join("+"),
			tableIds,
			maxParty,
			order,
			nextMs: Number.isFinite(nextMs) ? nextMs : null,
		};
		if (isFree(tableIds, stayMinutes)) return [{ ...base, kind: "open", minutes: null }];
		if (isFree(tableIds, 1)) {
			const until = Math.min(nextMs, nextBlockMs(state, tableIds, startMs));
			const minutes = Math.floor((until - startMs) / MINUTE) - state.settings.turnoverMinutes;
			return minutes >= MIN_STAY_MINUTES && isFree(tableIds, minutes) ? [{ ...base, kind: "short", minutes }] : [];
		}
		// 大きい卓に少人数が居る。相席にできる席数が残っていれば、最後の候補として出す
		const [item] = items;
		const seated = item!.now.reduce((sum, seat) => sum + seat.reservation.partySize, 0);
		return tableIds.length === 1 &&
			item!.now.length > 0 &&
			item!.blockedUntilMs === null &&
			seated + partySize <= maxParty
			? [{ ...base, kind: "shared", minutes: null }]
			: [];
	});
	const rank = { open: 0, short: 1, shared: 2 };
	return choices
		.sort(
			(a, b) =>
				rank[a.kind] - rank[b.kind] ||
				(b.minutes ?? 0) - (a.minutes ?? 0) ||
				a.tableIds.length - b.tableIds.length ||
				a.maxParty - b.maxParty ||
				a.order - b.order,
		)
		.map(({ order: _order, ...choice }) => choice);
}

export type SeatNowPlan = {
	choices: readonly SeatNowChoice[];
	/** 標準の利用時間（分） */
	usualMinutes: number;
	/** 案内できる卓が無いときの、次に空く時刻 */
	nextFreeMs: number | null;
};

/** 画面に出す内容を 1 回で計算する。卓の多い店舗では時間がかかるため、別のスレッドで行う */
export function seatNowPlan(
	state: LedgerState,
	{ partySize, stayMinutes, nowMs }: { partySize: number; stayMinutes: number | null; nowMs: number },
): SeatNowPlan {
	const usualMinutes = usualStayMinutes(state, partySize, nowMs);
	const choices = seatNowChoices(state, { partySize, stayMinutes: stayMinutes ?? usualMinutes, nowMs });
	const next = choices.some((choice) => choice.kind !== "shared")
		? undefined
		: slotsOf(state, { nowMs, channel: "staff", partySize }).slots.find(
				(slot) => slot.isAvailable && slot.startMs >= nowMs,
			);
	return { choices, usualMinutes, nextFreeMs: next?.startMs ?? null };
}

function nextBlockMs(state: LedgerState, tableIds: readonly string[], fromMs: number): number {
	const starts = Object.values(state.blocks)
		.filter((block) => (block.tableId === null || tableIds.includes(block.tableId)) && block.startMs > fromMs)
		.map((block) => block.startMs);
	return Math.min(Number.POSITIVE_INFINITY, ...starts);
}

export function seatNowCommand(input: {
	id: string;
	partySize: number;
	stayMinutes: number | null;
	choice: SeatNowChoice;
	name: string;
	entry: WaitlistEntry | null;
}): WalkInSeat {
	const { id, partySize, stayMinutes, choice, name, entry } = input;
	const limit = choice.kind === "short" ? choice.minutes : null;
	return {
		type: "walk_in.seat",
		id,
		code: newReservationCode(),
		partySize,
		tableIds: choice.tableIds,
		durationMinutes: limit === null ? stayMinutes : Math.min(limit, stayMinutes ?? limit),
		...(choice.kind === "shared" ? { onConflict: "overlap" as const } : {}),
		waitlistId: entry?.id ?? null,
		details: {
			guestName: name.trim() || null,
			...(entry
				? {
						guestId: entry.guestId,
						guestPhoneE164: entry.guestPhoneE164,
						guestEmail: entry.guestEmail,
						guestLanguage: entry.guestLanguage,
					}
				: {}),
		},
	};
}
