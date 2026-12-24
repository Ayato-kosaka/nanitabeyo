import { isBooked } from "@shared/domain/ledger/calendar";
import { reservationsOfDay, tableIdsOf } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { seatingTodo, visualStatusOf } from "../ledger";

/** いま手を打たないと困ることだけ。数字の報告は入れない */
export type Todo =
	| { kind: "tables" }
	| { kind: "request"; row: Reservation; leftMinutes: number | null }
	| { kind: "late"; row: Reservation; minutes: number }
	/** 次の組の卓に、まだ前の組がいる */
	| { kind: "occupied"; row: Reservation; next: Reservation; tableId: string; minutes: number }
	| { kind: "seating"; loose: number; changed: number }
	| { kind: "inbox"; count: number };

const MINUTE = 60_000;
/** 次の組が来るどのくらい前から «まだ空いていない» と言うか。早すぎると、ほとんどの卓が当てはまる */
const OCCUPIED_AHEAD_MS = 15 * MINUTE;
/** ほかの所で 1 行にまとめて出している受信箱の種類 */
const SHOWN_ELSEWHERE = new Set(["freeze_confirm", "request"]);

export function todosOf(state: LedgerState, nowMs: number, can: { seat: boolean }): Todo[] {
	if (Object.values(state.tables).every((table) => !table.isActive)) return [{ kind: "tables" }];
	const rows = reservationsOfDay(state);
	const todos: Todo[] = [];
	for (const row of rows) {
		if (row.status === "requested") {
			const leftMinutes =
				row.requestExpiresMs === null ? null : Math.max(0, Math.round((row.requestExpiresMs - nowMs) / MINUTE));
			todos.push({ kind: "request", row, leftMinutes });
		}
	}
	todos.sort((a, b) =>
		a.kind === "request" && b.kind === "request" ? (a.leftMinutes ?? Infinity) - (b.leftMinutes ?? Infinity) : 0,
	);
	const seated = rows.filter((row) => row.status === "seated" || row.status === "paid");
	for (const next of rows) {
		if (next.status !== "confirmed" || next.startMs - nowMs > OCCUPIED_AHEAD_MS) continue;
		const tableId = tableIdsOf(state, next.id).find((id) => !state.tables[id]?.isShared);
		const row = tableId && seated.find((other) => tableIdsOf(state, other.id).includes(tableId));
		if (row) todos.push({ kind: "occupied", row, next, tableId, minutes: Math.round((next.startMs - nowMs) / MINUTE) });
	}
	const blocked = new Set(todos.flatMap((todo) => (todo.kind === "occupied" ? [todo.next.id] : [])));
	for (const row of rows) {
		const { status, lateMinutes } = visualStatusOf(row, nowMs, state.settings);
		// 卓が空かずに待たせている組は «遅れ» ではない
		if (status === "late" && !blocked.has(row.id)) todos.push({ kind: "late", row, minutes: lateMinutes });
	}
	const seating = seatingTodo(state);
	if (can.seat && (seating.isWaiting || seating.changed + seating.loose > 0)) {
		todos.push({ kind: "seating", loose: seating.loose, changed: seating.changed });
	}
	const inbox = Object.values(state.inbox).filter((item) => item.status === "open");
	// 件数は受付箱の印とそろえる。この画面の上で済む物しか無いときは、受付箱へは行かせない
	if (inbox.some((item) => !SHOWN_ELSEWHERE.has(item.kind))) todos.push({ kind: "inbox", count: inbox.length });
	return todos;
}

const LARGE_PARTY = 8;
const isToCome = (row: Reservation) => row.status === "confirmed" || row.status === "requested";

/** 先に知っておかないと困るお客様。もう帰った組は出さない */
export function careOf(state: LedgerState): Reservation[] {
	return reservationsOfDay(state)
		.filter((row) => isToCome(row) || row.status === "seated")
		.filter(
			(row) =>
				row.allergies.length > 0 ||
				row.occasion !== null ||
				row.partySize >= LARGE_PARTY ||
				row.isPrivateHire ||
				Boolean(row.staffNote),
		)
		.sort((a, b) => a.startMs - b.startMs);
}
export const isLargeParty = (row: Reservation) => row.partySize >= LARGE_PARTY;

/** これから来る組。遅れている組も含む */
export const upcomingOf = (state: LedgerState): Reservation[] =>
	reservationsOfDay(state)
		.filter(isToCome)
		.sort((a, b) => a.startMs - b.startMs);

export type PeriodLoad = {
	id: string;
	name: string;
	groups: number;
	covers: number;
	inHouse: number;
	toCome: number;
	hours: { hour: number; covers: number }[];
};

/** 時間帯ごとの入りと、1 時間ごとに来る人数（仕込みと人の配置に使う） */
export function loadsOf(state: LedgerState, hourOf: (ms: number) => number): PeriodLoad[] {
	const rows = reservationsOfDay(state).filter((row) => isBooked(row.status));
	return state.periods
		.map((period) => {
			const own = rows.filter((row) => row.servicePeriodId === period.id);
			const hours = new Map<number, number>();
			for (const row of own) hours.set(hourOf(row.startMs), (hours.get(hourOf(row.startMs)) ?? 0) + row.partySize);
			return {
				id: period.id,
				name: period.name,
				groups: own.length,
				covers: own.reduce((sum, row) => sum + row.partySize, 0),
				inHouse: own.filter((row) => row.status === "seated" || row.status === "paid").length,
				toCome: own.filter(isToCome).length,
				hours: [...hours].map(([hour, covers]) => ({ hour, covers })).sort((a, b) => a.hour - b.hour),
			};
		})
		.filter((period) => period.groups > 0);
}

export function coursesOf(state: LedgerState): { name: string; count: number }[] {
	const counts = new Map<string, number>();
	for (const row of reservationsOfDay(state)) {
		if (!isBooked(row.status)) continue;
		for (const line of state.courseLines[row.id] ?? []) {
			counts.set(line.name, (counts.get(line.name) ?? 0) + line.quantity);
		}
	}
	return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}
