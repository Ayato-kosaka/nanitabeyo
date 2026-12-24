import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useGuestFormat } from "./format";

describe("客に見せる時刻", () => {
	const { result } = renderHook(() => useGuestFormat());
	const at = (iso: string) => Date.parse(iso);
	it("夜中の来店は «行く日» の翌、締め切りは暦の日で書く", () => {
		const ms = at("2026-12-26T01:30:00+09:00");
		expect(result.current.dateTime(ms, "Asia/Tokyo")).toBe("12月25日（金） 翌1:30");
		expect(result.current.moment(ms, "Asia/Tokyo")).toBe("12月26日（土） 1:30");
	});
	it("端末の地域ではなく、店の時刻で出す", () => {
		expect(result.current.dateTime(at("2026-12-25T19:00:00+09:00"), "Asia/Tokyo")).toBe("12月25日（金） 19:00");
	});
});
