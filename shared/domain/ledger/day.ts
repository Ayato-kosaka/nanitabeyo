/**
 * #2194 待ち・締め・受付の一時停止・受信箱への操作。
 */
import type {
	DayClose,
	DayFreeze,
	DayFreezeMode,
	InboxReopen,
	InboxResolve,
	ReceptionPause,
	WaitlistAccept,
	WaitlistAdd,
	WaitlistBook,
	WaitlistClose,
	WaitlistNotify,
	WaitlistReception,
} from "./commands";
import type { Draft } from "./draft";
import { reject } from "./reasons";
import { acceptOffer, actOnReservation, createReservation } from "./reservation";
import { reservationsOfDay, snapshotOf, summarizeDay } from "./select";
import type { DayState, LedgerEventKind, ServiceDay, WaitlistEntry } from "./types";

const MINUTE = 60_000;

function openEntry(draft: Draft, id: string): WaitlistEntry {
	const entry = draft.state.waitlist[id] ?? reject("not_found", { entity: "waitlist", id });
	if (entry.status !== "waiting" && entry.status !== "notified") reject("waitlist_closed", { status: entry.status });
	return entry;
}

export function addToWaitlist(draft: Draft, command: WaitlistAdd): void {
	const { state } = draft;
	const { entry } = command;
	if (!draft.isStaff && !state.settings.waitlistEnabled) reject("waitlist_closed", { status: "off" });
	if (state.waitlist[entry.id]) reject("already_exists", { entity: "waitlist", id: entry.id });
	if (!Number.isInteger(entry.partySize) || entry.partySize < 1) reject("invalid_input", { field: "partySize" });
	if (entry.guestName.trim() === "") reject("invalid_input", { field: "guestName" });
	const tickets = Object.values(state.waitlist).map((other) => other.ticketNo ?? 0);
	draft.insert("waitlist", {
		desiredFromMs: null,
		desiredToMs: null,
		guestId: null,
		guestPhoneE164: null,
		guestEmail: null,
		guestLanguage: "ja",
		seatTypeId: null,
		courseId: null,
		...entry,
		serviceDate: state.serviceDate,
		// 店頭の順番の番号。帰った人の番号も使い回さない（呼び間違えるため）
		ticketNo: entry.kind === "walk_in" ? Math.max(0, ...tickets) + 1 : null,
		status: "waiting",
		notifiedMs: null,
		offerExpiresMs: null,
		reservationId: null,
		createdMs: draft.occurredMs,
	});
	if (!draft.isStaff) draft.notify("waitlist", null, { code: "joined", waitlistIds: [entry.id] });
}

export function notifyWaitlist(draft: Draft, command: WaitlistNotify): void {
	const entry = openEntry(draft, command.id);
	const { offer } = command;
	const offerExpiresMs = draft.ctx.nowMs + draft.state.settings.waitlistOfferMinutes * MINUTE;
	releaseOffer(draft, entry);
	if (offer) {
		createReservation(draft, {
			type: "reservation.create",
			id: offer.reservationId,
			code: offer.code,
			source: "store_page",
			startMs: offer.startMs,
			partySize: entry.partySize,
			seatTypeId: entry.seatTypeId,
			courses: entry.courseId ? [{ courseId: entry.courseId, quantity: entry.partySize }] : [],
			details: {
				guestId: entry.guestId,
				guestName: entry.guestName,
				guestPhoneE164: entry.guestPhoneE164,
				guestEmail: entry.guestEmail,
				guestLanguage: entry.guestLanguage,
			},
			hold: true,
		});
		draft.update("reservations", offer.reservationId, { holdExpiresMs: offerExpiresMs });
	}
	draft.mark("waitlist", entry.id, "notified");
	draft.update("waitlist", entry.id, {
		status: "notified",
		notifiedMs: draft.occurredMs,
		offerExpiresMs,
		reservationId: offer?.reservationId ?? null,
	});
}

/** 待っている客のために押さえた席を手放す */
function releaseOffer(draft: Draft, entry: WaitlistEntry): void {
	const held = entry.reservationId ? draft.state.reservations[entry.reservationId] : undefined;
	if (held?.status !== "hold") return;
	draft.mark("reservation", held.id, "cancelled");
	draft.update("reservations", held.id, {
		status: "cancelled",
		cancelledMs: draft.occurredMs,
		cancelledBy: "system",
		cancelReason: "offer_closed",
		holdExpiresMs: null,
	});
	draft.refreshSeats(held.id);
}

export function acceptWaitlist(draft: Draft, command: WaitlistAccept): void {
	const entry = openEntry(draft, command.id);
	if (entry.status !== "notified" || !entry.reservationId) reject("waitlist_closed", { status: entry.status });
	acceptOffer(draft, entry.reservationId!);
	draft.mark("waitlist", entry.id, "booked");
	draft.update("waitlist", entry.id, { status: "booked" });
}

export function bookWaitlist(draft: Draft, command: WaitlistBook): void {
	const entry = openEntry(draft, command.id);
	// 店から «空きました» と知らせた客なので、受付の締切（◯分前まで）では断らない
	const ignoresLead = entry.status === "notified";
	releaseOffer(draft, entry);
	createReservation(draft, { type: "reservation.create", ...command.reservation }, { ignoresLead });
	draft.mark("waitlist", entry.id, "booked");
	draft.update("waitlist", entry.id, { status: "booked", reservationId: command.reservation.id });
}

export function closeWaitlist(draft: Draft, command: WaitlistClose): void {
	const entry = openEntry(draft, command.id);
	releaseOffer(draft, entry);
	draft.mark("waitlist", entry.id, "closed");
	draft.update("waitlist", entry.id, { status: command.status });
}

export function setWaitlistReception(draft: Draft, command: WaitlistReception): void {
	draft.mark("settings", draft.state.storeId, command.isOn ? "resumed" : "paused");
	draft.setSettings({ waitlistEnabled: command.isOn });
}

const DAY_MOVES: Record<"freeze" | "await_confirm" | "unfreeze" | "close" | "reopen" | "review", readonly DayState[]> =
	{
		freeze: ["open", "awaiting_confirm"],
		await_confirm: ["open"],
		unfreeze: ["awaiting_confirm", "frozen"],
		close: ["open", "awaiting_confirm", "frozen"],
		reopen: ["closed"],
		review: ["frozen"],
	};

function changeDay(
	draft: Draft,
	move: keyof typeof DAY_MOVES,
	state: DayState,
	kind: LedgerEventKind,
	set: Partial<ServiceDay> = {},
): void {
	const { day, serviceDate } = draft.state;
	const current = day?.state ?? "open";
	if (!DAY_MOVES[move].includes(current)) reject("day_state", { state: current });
	const id = day?.id ?? draft.ctx.newId();
	if (!day) {
		draft.insert("service_days", {
			id,
			serviceDate,
			state: "open",
			frozenMs: null,
			frozenBy: null,
			reviewedSnapshot: null,
			reviewedMs: null,
			reviewedBy: null,
			closedMs: null,
			report: null,
		});
	}
	draft.mark("service_day", id, kind);
	draft.update("service_days", id, { state, ...set });
}

const reviewed = (draft: Draft): Partial<ServiceDay> => ({
	reviewedSnapshot: snapshotOf(draft.state),
	reviewedMs: draft.occurredMs,
	reviewedBy: draft.ctx.actor.id,
});

/** 配席を確定する。ここから先、自動配席は今ある予約を動かさない */
export function freezeDay(draft: Draft, command: DayFreeze): void {
	const unassigned = reservationsOfDay(draft.state).filter((r) => r.isUnassigned);
	if (unassigned.length > 0) {
		const details = { reservationIds: unassigned.map((r) => r.id) };
		if (!command.override) reject("unassigned_remaining", details, true);
		draft.warn("unassigned_remaining", details);
	}
	changeDay(draft, "freeze", "frozen", "frozen", {
		frozenMs: draft.occurredMs,
		frozenBy: draft.ctx.actor.id,
		...reviewed(draft),
	});
	for (const item of Object.values(draft.state.inbox)) {
		if (item.status === "open" && item.kind === "freeze_confirm") draft.closeInbox(item.id);
	}
}
/** 固めたあとに入った予約・変わった席を «確かめた» にする */
export function reviewDay(draft: Draft): void {
	changeDay(draft, "review", "frozen", "changed", reviewed(draft));
}
export function setFreezeMode(draft: Draft, command: DayFreezeMode): void {
	draft.mark("settings", draft.state.storeId, "changed");
	draft.setSettings({ freezeMode: command.mode });
}
export function awaitDayConfirm(draft: Draft): void {
	changeDay(draft, "await_confirm", "awaiting_confirm", "awaiting_confirm");
	draft.notify("freeze_confirm", null, { code: "ready_to_freeze", serviceDate: draft.state.serviceDate });
}
export function unfreezeDay(draft: Draft): void {
	// 解除した時刻を残す。残さないと、締めの時刻を過ぎた日は 1 分後に自動でまた締まる（clock.ts の plannedDue）
	changeDay(draft, "unfreeze", "open", "unfrozen", {
		frozenMs: null,
		frozenBy: null,
		reviewedMs: draft.occurredMs,
		reviewedBy: draft.ctx.actor.id,
	});
	for (const item of Object.values(draft.state.inbox)) {
		if (item.status === "open" && item.kind === "freeze_confirm") draft.closeInbox(item.id);
	}
}
export function reopenDay(draft: Draft): void {
	changeDay(draft, "reopen", "frozen", "reopened", { closedMs: null, report: null });
}

/** 1 日を閉じて、集計を残す */
export function closeDay(draft: Draft, command: DayClose): void {
	const rows = reservationsOfDay(draft.state);
	const seated = rows.filter((r) => r.status === "seated" || r.status === "paid");
	const waiting = rows.filter((r) => r.status === "hold" || r.status === "requested" || r.status === "confirmed");
	// まだ来る時刻になっていない予約は «来なかった» にできない
	const isEarly = waiting.some((r) => r.startMs > draft.occurredMs || r.status !== "confirmed");
	if ((seated.length > 0 && !command.leaveSeated) || (waiting.length > 0 && (!command.markNoShow || isEarly))) {
		reject("open_reservations", { seatedIds: seated.map((r) => r.id), confirmedIds: waiting.map((r) => r.id) });
	}
	for (const r of seated) actOnReservation(draft, { type: "reservation.action", id: r.id, action: "leave" });
	for (const r of waiting) actOnReservation(draft, { type: "reservation.action", id: r.id, action: "no_show" });
	for (const entry of Object.values(draft.state.waitlist)) {
		if (entry.status !== "waiting" && entry.status !== "notified") continue;
		draft.mark("waitlist", entry.id, "closed");
		draft.update("waitlist", entry.id, { status: "expired" });
	}
	changeDay(draft, "close", "closed", "closed", { closedMs: draft.occurredMs, report: summarizeDay(draft.state) });
}

export function pauseReception(draft: Draft, command: ReceptionPause): void {
	const { untilMs } = command;
	if (untilMs !== null && !(Number.isFinite(untilMs) && untilMs > draft.ctx.nowMs)) {
		reject("invalid_input", { field: "untilMs" });
	}
	draft.mark("settings", draft.state.storeId, untilMs === null ? "resumed" : "paused");
	draft.setSettings({ webPausedUntilMs: untilMs });
}

export function resolveInboxItem(draft: Draft, command: InboxResolve): void {
	const item = draft.state.inbox[command.id] ?? reject("not_found", { entity: "inbox", id: command.id });
	// 2 台で同時に片付けたときは、先の人の名前を残す
	if (item.status === "done") return;
	draft.mark("inbox", item.id, "resolved");
	draft.closeInbox(item.id);
}

export function reopenInboxItem(draft: Draft, command: InboxReopen): void {
	const item = draft.state.inbox[command.id] ?? reject("not_found", { entity: "inbox", id: command.id });
	if (item.status === "open") return;
	draft.mark("inbox", item.id, "reopened");
	draft.update("inbox_items", item.id, { status: "open", handledBy: null, handledName: null, handledMs: null });
}
