import { describe, expect, it } from "vitest";
import { formatDate, formatTime, minuteOf } from "./time";

describe("店の時間", () => {
	const zone = "Asia/Tokyo";
	it("端末がどこにあっても、店の時刻で出す", () => {
		expect(formatTime(Date.parse("2027-01-08T10:30:00Z"), zone)).toBe("19:30");
	});
	it("日付が変わったあとの予約を、前の営業日の 25 時台として出す", () => {
		const ms = Date.parse("2027-01-08T16:30:00Z");
		expect(minuteOf(ms, "2027-01-08", zone, 29)).toBe(25 * 60 + 30);
	});
	it("日付に曜日を付ける", () => {
		expect(formatDate("2027-01-08")).toContain("金");
	});
});
