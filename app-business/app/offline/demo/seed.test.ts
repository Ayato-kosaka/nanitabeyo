import { addDays, toInstant } from "@shared/domain/serviceDate";
import { describe, expect, it } from "vitest";
import { DEMO_START_MINUTE, DEMO_TIME_ZONE, demoLedger } from "./seed";

describe("見本の台帳の、未達の通知", () => {
	it("どの日に開いても、メールを送信した予約の、メールの不達である", () => {
		const reasons = Array.from({ length: 28 }, (_, day) => {
			const serviceDate = addDays("2026-12-24", day);
			const nowMs = toInstant(serviceDate, DEMO_START_MINUTE, DEMO_TIME_ZONE).getTime();
			const state = demoLedger("standard", { serviceDate, nowMs });
			return Object.values(state.inbox)
				.filter((item) => item.kind === "delivery_failed")
				.map(({ reservationId, payload }) => {
					const row = state.reservations[reservationId!]!;
					return `${row.guestEmail ? "email" : "none"}: ${String(payload.reason)}`;
				});
		}).flat();
		expect(reasons).not.toHaveLength(0);
		expect([...new Set(reasons)]).toEqual(["email: address_unknown"]);
	});
});
