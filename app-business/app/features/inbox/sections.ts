import type { InboxEntry, InboxReservation } from "@shared/contracts/inbox";
import {
	INBOX_NOTICE_KINDS,
	type InboxItem,
	type InboxKind,
	type LedgerState,
	type Reservation,
} from "@shared/domain/ledger/types";
import type { BadgeTone } from "../../ui";

/** 上から順に出す。待たせている人がいるもの → 放っておくと困るもの → 知らせだけのもの */
export const SECTIONS = {
	reply: ["request"],
	check: [
		"delivery_failed",
		"overlap",
		"duplicate",
		"correction",
		"payment",
		"offline_conflict",
		"voice",
		"risk",
		"unattended",
		"freeze_confirm",
		"web_guard",
		"pos_match",
		"ai_proposal",
	],
	news: INBOX_NOTICE_KINDS,
} as const satisfies Record<string, readonly InboxKind[]>;
export type SectionKey = keyof typeof SECTIONS;
/** 種別のラベルの色。受付管理とホームで同じにする */
export const KIND_TONE: Partial<Record<InboxKind, BadgeTone>> = {
	request: "warn",
	delivery_failed: "danger",
	overlap: "danger",
	correction: "danger",
	offline_conflict: "warn",
	duplicate: "warn",
	payment: "warn",
	risk: "warn",
	new: "ok",
	cancelled: "neutral",
};

export const SECTION_KEYS = Object.keys(SECTIONS) as SectionKey[];

export const idsIn = (payload: InboxItem["payload"], key: string): readonly string[] => {
	const value = payload[key];
	return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
};

function reservationOf(state: LedgerState, row: Reservation): InboxReservation {
	return {
		id: row.id,
		code: row.code,
		status: row.status,
		lockNo: row.lockNo,
		serviceDate: row.serviceDate,
		startMs: row.startMs,
		partySize: row.partySize,
		source: row.source,
		sourceMedia: row.sourceMedia,
		guestName: row.guestName,
		guestId: row.guestId,
		guestPhoneE164: row.guestPhoneE164,
		guestRequest: row.guestRequest,
		allergies: row.allergies,
		occasion: row.occasion,
		tables: (state.seats[row.id] ?? []).map((seat) => state.tables[seat.tableId]?.name ?? ""),
		courses: (state.courseLines[row.id] ?? []).map((line) => line.name),
		requestExpiresMs: row.requestExpiresMs,
	};
}

/** 切れている間とお試しの店では、端末にある «その日の台帳» から組み立てる。ほかの日の予約は中身が空になる */
export function entryFromLedger(state: LedgerState, item: InboxItem): InboxEntry {
	const find = (id: string) => {
		const row = state.reservations[id];
		return row ? [reservationOf(state, row)] : [];
	};
	return {
		...item,
		assignee: null,
		reservation: find(item.reservationId ?? "")[0] ?? null,
		others: idsIn(item.payload, "reservationIds")
			.filter((id) => id !== item.reservationId)
			.flatMap(find),
		waiting: idsIn(item.payload, "waitlistIds").flatMap((id) => {
			const row = state.waitlist[id];
			return row ? [{ ...row, id }] : [];
		}),
	};
}
export const entriesFromLedger = (
	state: LedgerState,
	status: InboxItem["status"],
	kinds: readonly InboxKind[] | null,
): InboxEntry[] =>
	Object.values(state.inbox)
		.filter((item) => item.status === status && (kinds === null || kinds.includes(item.kind)))
		.sort((a, b) =>
			status === "done"
				? (b.handledMs ?? 0) - (a.handledMs ?? 0)
				: b.createdMs - a.createdMs || a.id.localeCompare(b.id),
		)
		.map((item) => entryFromLedger(state, item));

/** 答えを待つ間に、この端末かほかの端末で押された分を重ねる。押した日の写しにだけ先に出るので、両方を見る */
export function withLocal(entry: InboxEntry, states: readonly LedgerState[]): InboxEntry {
	const item = states.map((state) => state.inbox[entry.id]).find((local) => local && local.status !== entry.status);
	const holder = states.find((state) => state.reservations[entry.reservationId ?? ""]);
	return {
		...entry,
		...(item && {
			status: item.status,
			handledBy: item.handledBy,
			handledName: item.handledName,
			handledMs: item.handledMs,
		}),
		reservation:
			holder && entry.reservation
				? {
						...reservationOf(holder, holder.reservations[entry.reservationId!]!),
						guestId: entry.reservation.guestId,
						guestRequest: entry.reservation.guestRequest,
						allergies: entry.reservation.allergies,
					}
				: entry.reservation,
	};
}
