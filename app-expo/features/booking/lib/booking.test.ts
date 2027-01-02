import { bookingFormat } from "@/features/booking/lib/format";
import { bookingProblem } from "@/features/booking/lib/problem";
import { canSayLate, headingOf, isUpcoming, noteKeyOf } from "@/features/booking/lib/status";
import { waitRange } from "@/features/booking/lib/waitRange";
import type { MyBooking } from "@/features/booking/stores/useBookingsStore";
import i18n from "@/lib/i18n";

const TOKYO = "Asia/Tokyo";
const HOUR = 3_600_000;
/** 2026-12-26 01:30（日本）= 12/25 の営業日の 25:30 */
const LATE_NIGHT = Date.UTC(2026, 11, 25, 16, 30);

describe("予約の日付と時刻", () => {
	const before = i18n.locale;
	afterEach(() => {
		i18n.locale = before;
	});

	it("来店は店の営業日で、締め切りは暦の日で書く", () => {
		i18n.locale = "ja-JP";
		const format = bookingFormat("ja-JP");
		expect(format.dateTime(LATE_NIGHT, TOKYO)).toBe("12月25日(金) 翌1:30");
		expect(format.moment(LATE_NIGHT, TOKYO)).toBe("12月26日(土) 1:30");
	});

	it("アラビア語でも、西暦と 0〜9 で書く（店の人と同じ日付になる）", () => {
		i18n.locale = "ar-SA";
		const text = bookingFormat("ar-SA").date("2026-12-25");
		expect(text).toContain("25");
		expect(text).not.toMatch(/[٠-٩]/);
	});

	it("1 人のときは、複数の形にしない", () => {
		i18n.locale = "en-US";
		const format = bookingFormat("en-US");
		expect(format.people(1)).toBe("1 person");
		expect(format.people(2)).toBe("2 people");
	});
});

describe("予約の状態", () => {
	const at = (status: MyBooking["status"], startMs = 0) => ({ status, startMs }) as MyBooking;
	it("来店の 2 時間後までは «これから» に残す", () => {
		expect(isUpcoming(at("confirmed"), HOUR)).toBe(true);
		expect(isUpcoming(at("confirmed"), 2 * HOUR)).toBe(false);
		expect(isUpcoming(at("cancelled", 5 * HOUR), 0)).toBe(false);
	});
	it("遅れる連絡は、当日の決まった予約だけ", () => {
		expect(canSayLate(at("confirmed", 3 * HOUR), 0)).toBe(true);
		expect(canSayLate(at("confirmed", 13 * HOUR), 0)).toBe(false);
		expect(canSayLate(at("requested", 3 * HOUR), 0)).toBe(false);
	});
	it("決まった予約には添え字を付けず、誰が取り消したかを言い分ける", () => {
		expect(noteKeyOf(at("confirmed"))).toBeNull();
		expect(noteKeyOf(at("requested"))).toBe("requestedShort");
		const titleOf = (status: MyBooking["status"], cancelledBy: "guest" | "store" | null, isNew: boolean) =>
			headingOf({ status, cancelledBy, hasEmail: true }, isNew, false).title;
		expect(titleOf("cancelled", "guest", false)).toBe("cancelledByGuest");
		expect(titleOf("cancelled", "store", false)).toBe("cancelledByStore");
		expect(titleOf("confirmed", null, true)).toBe("confirmedNew");
	});
});

describe("キャンセル待ちの幅", () => {
	it("入りたかった時刻の前後 1 時間から始める", () => {
		expect(waitRange([1020, 1320], 1140, null)).toMatchObject({ from: 1080, to: 1200 });
	});
	it("店の時刻からはみ出さず、最後が最初より前にならない", () => {
		expect(waitRange([1020, 1320], 1020, null)).toMatchObject({ from: 1020, to: 1080 });
		expect(waitRange([1020, 1320], 1140, { from: 1260, to: 1080 })).toMatchObject({ from: 1260, to: 1260 });
	});
});

describe("bookingProblem", () => {
	const refused = (errorCode: string) => Object.assign(new Error(errorCode), { errorCode, status: 409 });
	it("件数の上限で断られた人に、もう一度押すよう勧めない", () => {
		expect(bookingProblem(refused("GUEST_LIMIT_REACHED"))).toBe(i18n.t("Booking.reasonLimit"));
	});
	it("つながらない・混んでいる・こちらの不具合を、別の文で伝える", () => {
		const of = (over: object) => bookingProblem(Object.assign(new Error("x"), over));
		expect(of({ code: "network_error" })).toBe(i18n.t("Booking.errorOffline"));
		expect(of({ status: 429 })).toBe(i18n.t("Booking.errorBusy"));
		expect(of({ status: 503 })).toBe(i18n.t("Booking.errorServer"));
	});
});
