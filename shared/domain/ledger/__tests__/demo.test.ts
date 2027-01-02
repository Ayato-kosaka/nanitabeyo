import test from "node:test";
import assert from "node:assert/strict";
import { createDemoDays, createDemoLedger, demoId } from "../demo";
import { lateReservations, minuteOf, reservationsOfDay } from "../select";
import { toInstant } from "../../serviceDate";
import { assertConsistent } from "./fixture";

const DATE = "2026-12-25";
const at = (hour: number, minute = 0) => toInstant(DATE, hour * 60 + minute, "Asia/Tokyo").getTime();

test("同じ種と日付なら、いつ作っても同じ。種を変えれば変わる", () => {
	const a = createDemoLedger({ serviceDate: DATE, seed: 3 });
	assert.deepEqual(createDemoLedger({ serviceDate: DATE, seed: 3 }), a);
	assert.notDeepEqual(createDemoLedger({ serviceDate: DATE, seed: 4 }).reservations, a.reservations);
	assert.match(demoId("x"), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("どの種・どの日でも辻褄が合い、40 組前後の混んだ店になる", () => {
	const days = ["2026-12-23", "2026-12-25", "2026-12-27", "2027-01-01", "2027-02-11", "2027-08-14"];
	for (const serviceDate of days) {
		for (let seed = 1; seed <= 5; seed++) {
			const state = createDemoLedger({ serviceDate, seed });
			assertConsistent(state);
			const live = reservationsOfDay(state);
			assert.ok(live.length >= 33 && live.length <= 52, `${serviceDate} ${seed}: ${live.length} 組`);
			assert.equal(
				new Set(Object.values(state.reservations).map((r) => r.code)).size,
				Object.keys(state.reservations).length,
			);
			assert.equal(
				live.filter((r) => r.isUnassigned && r.status === "confirmed").length >= 1,
				true,
				`${serviceDate} ${seed}: 未配置`,
			);
			assert.equal(live.filter((r) => r.status === "hold").length, 1, `${serviceDate} ${seed}: 仮押さえ`);
			const overlapped = Object.values(state.seats)
				.flat()
				.filter((seat) => seat.allowOverlap).length;
			// カウンターの予約をテーブル席へ移して受けるため（#2298）、長居した客と次の客が重なる席がある
			assert.ok(overlapped <= 6, `${serviceDate} ${seed}: 重なり ${overlapped}`);
		}
	}
});

test("画面で確かめたい客がそろっている", () => {
	const state = createDemoLedger({ serviceDate: DATE });
	assert.equal(Object.keys(state.tables).length, 14);
	const all = reservationsOfDay(state);
	const has = (check: (r: (typeof all)[number]) => boolean) => all.some(check);
	assert.ok(has((r) => (r.guestName ?? "").length > 20 && r.partySize === 8));
	assert.ok(has((r) => r.allergies.length > 0));
	assert.ok(has((r) => r.occasion === "誕生日"));
	assert.ok(has((r) => r.guestLanguage === "en" && r.tags.includes("車いす")));
	assert.ok(has((r) => r.status === "no_show"));
	assert.ok(has((r) => r.status === "cancelled"));
	assert.ok(has((r) => r.source === "walk_in"));
	assert.ok(has((r) => r.lateMinutes === 30));
	assert.ok(lateReservations(state, at(19, 10)).length > 0);
	assert.ok(Object.values(state.inbox).some((item) => item.status === "open"));
	assert.equal(Object.values(state.waitlist).length, 3);
	assert.equal(Object.values(state.sections).length, 2);
});

test("人の名前以外の連絡先は、使われていない番号と example.com だけ", () => {
	for (const r of Object.values(createDemoLedger({ serviceDate: DATE }).reservations)) {
		assert.ok(r.guestEmail === null || r.guestEmail.endsWith("@example.com"));
		assert.ok(
			r.guestPhoneE164 === null ||
				r.guestPhoneE164.startsWith("+819000010") ||
				r.guestPhoneE164.startsWith("+8190000100"),
		);
	}
});

test("時刻を渡すと、その時刻までの姿になる", () => {
	const morning = createDemoLedger({ serviceDate: DATE, nowMs: at(9) });
	assert.ok(reservationsOfDay(morning).every((r) => ["confirmed", "cancelled", "hold"].includes(r.status)));
	const night = createDemoLedger({ serviceDate: DATE, nowMs: at(26) });
	const open = reservationsOfDay(night).filter((r) => r.status === "seated" || r.status === "paid");
	assert.deepEqual(
		open.map((r) => minuteOf(night, r.startMs)),
		[],
	);
	assert.ok(reservationsOfDay(night).filter((r) => r.status === "left").length > 25);

	const days = createDemoDays({ serviceDate: DATE, nowMs: at(19, 10) }, -1, 1);
	assert.deepEqual(
		days.map((day) => day.serviceDate),
		["2026-12-24", "2026-12-25", "2026-12-26"],
	);
	assert.ok(reservationsOfDay(days[0]).filter((r) => r.status === "left").length > 20);
	assert.ok(reservationsOfDay(days[2]).every((r) => r.status !== "seated"));
	assert.deepEqual(days[1], createDemoLedger({ serviceDate: DATE, nowMs: at(19, 10) }));
});
