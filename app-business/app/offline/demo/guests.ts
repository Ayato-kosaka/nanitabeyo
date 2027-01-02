import type { ReservationGuest } from "@shared/contracts/booking";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { GUEST_LIMIT, type GuestMatch } from "../reads";

/**
 * #2197 お試しの客の名簿。開いた日の予約から組み立てる（名簿だけを別に持つと、予約の中身と食い違う）。
 * «常連» の印がある客は、前にも来ていたことにする。
 */
const REGULAR_VISITS = 6;

export function demoGuest(days: readonly LedgerState[], row: Reservation): GuestMatch & ReservationGuest {
	const own = days.flatMap((state) =>
		Object.values(state.reservations).filter(
			(other) => other.guestName === row.guestName && other.guestPhoneE164 === row.guestPhoneE164,
		),
	);
	const past = own.filter((other) => other.status === "left");
	const isRegular = own.some((other) => other.tags.includes("常連"));
	return {
		id: row.id,
		name: row.guestName ?? "",
		phoneE164: row.guestPhoneE164,
		phoneLast4: row.guestPhoneE164?.slice(-4) ?? null,
		email: row.guestEmail,
		visitCount: past.length + (isRegular ? REGULAR_VISITS : 0),
		noShowCount: own.filter((other) => other.status === "no_show").length,
		cancelCount: own.filter((other) => other.status === "cancelled").length,
		lastVisitMs: past.length > 0 ? Math.max(...past.map((other) => other.leftMs ?? other.endMs)) : null,
		isVip: false,
		isBlocked: false,
		tags: [...new Set(own.flatMap((other) => other.tags))],
		allergies: [...new Set(own.flatMap((other) => other.allergies))],
		note: null,
		preferences: null,
	};
}

export function demoGuests(days: readonly LedgerState[], query: string): GuestMatch[] {
	const digits = query.normalize("NFKC").replace(/\D/g, "").replace(/^0/, "");
	const text = query.trim();
	const found = new Map<string, GuestMatch>();
	for (const state of days) {
		for (const row of Object.values(state.reservations)) {
			if (!row.guestName || found.size >= GUEST_LIMIT) continue;
			const isMatch = digits.length >= 3 ? row.guestPhoneE164?.slice(3).includes(digits) : row.guestName.includes(text);
			const key = `${row.guestName}|${row.guestPhoneE164}`;
			if (isMatch && !found.has(key)) found.set(key, demoGuest(days, row));
		}
	}
	return [...found.values()];
}
