/**
 * #2194 時刻が来たらすること（仮押さえの期限・返事の期限・延長・自動の退店・自動の締め）。
 *
 * 【設計】
 * - «いま何をすべきか» を操作（command）の一覧で返すだけで、台帳は変えない。サーバーの定時の処理と、
 *   端末の中だけで動くお試しが、同じ一覧を decide に当てる。
 * - 同じ時刻に 2 回呼んでも困らない（当てたあとの台帳では、同じ操作はもう出てこない）。
 *   2 つの処理が «当てる前の台帳» を同時に読んだときは、同じ judgedKey になるので、鍵で 1 回にする。
 */
import { startMinutesOf, periodsFor } from "../availability";
import { isOccupying } from "../reservationStatus";
import { toInstant } from "../serviceDate";
import type { LedgerCommand } from "./commands";
import { reservationsOfDay } from "./select";
import type { LedgerState } from "./types";

const MINUTE = 60_000;

export type DueCommand = {
	command: LedgerCommand;
	/** この時刻に起きるはずだったこと。ctx.occurredMs に渡す */
	dueMs: number;
};

/** その日の最初の入店の時刻。休みの日は null */
export function openingMs(state: LedgerState): number | null {
	const periods = periodsFor(state.periods, state.serviceDate, state.overrides, {
		isHoliday: state.isHoliday,
		rule: state.settings.holidayRule,
	});
	const minutes = periods.flatMap((period) => startMinutesOf(period, state.settings.slotMinutes));
	if (minutes.length === 0) return null;
	return toInstant(state.serviceDate, Math.min(...minutes), state.timeZone).getTime();
}

function plannedDue(state: LedgerState): DueCommand[] {
	const { settings } = state;
	const due: DueCommand[] = [];
	const cancel = (id: string, cancelReason: string): LedgerCommand => ({
		type: "reservation.action",
		id,
		action: "cancel",
		cancelledBy: "system",
		cancelReason,
	});
	for (const r of reservationsOfDay(state)) {
		if (r.status === "hold" && r.holdExpiresMs !== null) {
			due.push({ dueMs: r.holdExpiresMs, command: cancel(r.id, "hold_expired") });
		}
		if (r.status === "requested" && r.requestExpiresMs !== null) {
			due.push({ dueMs: r.requestExpiresMs, command: cancel(r.id, "request_expired") });
		}
		if (r.status === "paid" && r.paidMs !== null && settings.autoLeaveMinutesAfterPaid !== null) {
			due.push({
				dueMs: r.paidMs + settings.autoLeaveMinutesAfterPaid * MINUTE,
				command: { type: "reservation.action", id: r.id, action: "leave" },
			});
		}
	}
	for (const entry of Object.values(state.waitlist)) {
		if (entry.status !== "notified" || entry.offerExpiresMs === null) continue;
		due.push({
			dueMs: entry.offerExpiresMs,
			command: { type: "waitlist.close", id: entry.id, status: "expired" },
		});
	}
	const opening = openingMs(state);
	const freezeMs = opening === null ? null : opening - settings.freezeMinutesBeforeOpen * MINUTE;
	// 締めの時刻を過ぎてから人が解除した日は、もう自動では締めない
	const isOpenedByHand = (state.day?.reviewedMs ?? -Infinity) >= (freezeMs ?? Infinity);
	if (freezeMs !== null && (state.day?.state ?? "open") === "open" && !isOpenedByHand) {
		// 卓が未定の予約が残る日は、自動では確定しない。確定すると、その予約のために席を空けられなくなる
		const isReady = settings.freezeMode === "auto" && !reservationsOfDay(state).some((r) => r.isUnassigned);
		due.push({ dueMs: freezeMs, command: { type: isReady ? "day.freeze" : "day.await_confirm" } });
	}
	return due;
}

/**
 * 期限の過ぎた仮押さえを外した台帳。空きを見せる前に通す。
 * 片付ける処理は 1 分ごとなので、それまでの間も «空いている» と答える
 */
export function withoutExpiredHolds(state: LedgerState, nowMs: number): LedgerState {
	const entries = Object.entries(state.reservations);
	const kept = entries.filter(([, r]) => r.status !== "hold" || r.holdExpiresMs === null || nowMs < r.holdExpiresMs);
	return kept.length === entries.length ? state : { ...state, reservations: Object.fromEntries(kept) };
}

/** 予定を過ぎても帰っていない組の帯を、次の刻みまで延ばす */
function overruns(state: LedgerState, nowMs: number): DueCommand[] {
	const step = state.settings.overrunStepMinutes * MINUTE;
	return Object.values(state.reservations).flatMap((r) => {
		if (!isOccupying(r.status) || (r.status !== "seated" && r.status !== "paid") || r.endMs > nowMs) return [];
		const endMs = r.endMs + Math.ceil((nowMs - r.endMs + 1) / step) * step;
		// 目の前に客がいるので、後ろの予約を動かし、動かせなければ重ねて受信箱で知らせる
		return [{ dueMs: nowMs, command: { type: "reservation.extend", id: r.id, endMs, onConflict: "force" } }];
	});
}

/** いま当てるべき操作。古いものから */
export function dueCommands(state: LedgerState, nowMs: number): DueCommand[] {
	const due = plannedDue(state).filter((item) => item.dueMs <= nowMs);
	const leaving = new Set(
		due.flatMap(({ command }) => ("action" in command && command.action === "leave" ? [command.id] : [])),
	);
	const extending = overruns(state, nowMs).filter(({ command }) => !("id" in command && leaving.has(command.id)));
	return [...due, ...extending].sort((a, b) => a.dueMs - b.dueMs);
}

/**
 * «どの版を見て、何をすると決めたか»。同じ版を見て決めた同じ操作は同じ値になる。
 * 操作の鍵（mutationId）をこれから作ると、同時に走った 2 つ目は 1 つ目の結果を受け取るだけになる
 */
export function judgedKey(state: LedgerState, command: LedgerCommand): readonly unknown[] {
	const id = "id" in command ? command.id : null;
	const seen = id ? (state.reservations[id]?.lockNo ?? state.waitlist[id]?.offerExpiresMs) : state.day;
	return [state.storeId, state.serviceDate, command, seen ?? null];
}

/** 次に dueCommands を呼ぶべき時刻。無ければ null */
export function nextDueMs(state: LedgerState, nowMs: number): number | null {
	const times = plannedDue(state).map((item) => item.dueMs);
	for (const r of Object.values(state.reservations)) {
		if (r.status === "seated" || r.status === "paid") times.push(r.endMs);
	}
	const later = times.filter((ms) => ms > nowMs);
	return later.length > 0 ? Math.min(...later) : null;
}
