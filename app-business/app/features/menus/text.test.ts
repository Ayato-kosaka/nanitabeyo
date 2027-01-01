import { describe, expect, it } from "vitest";
import { backDayText } from "./text";

const t = ((key: string, { date }: { date: string }) => `${key}:${date}`) as unknown as Parameters<
	typeof backDayText
>[3];
const textAt = (serviceDate: string, now: string) => backDayText(serviceDate, Date.parse(now), "Asia/Tokyo", t);

describe("本日売り切れが販売中に戻る日", () => {
	it("営業中は、翌日を «明日» と示す", () => {
		expect(textAt("2026-12-24", "2026-12-24T19:10:00+09:00")).toBe("dayTomorrow:12/25（金）");
	});
	it("日付が変わり、営業日が変わる前の深夜は、«本日» と示す", () => {
		expect(textAt("2026-12-24", "2026-12-25T01:30:00+09:00")).toBe("dayToday:12/25（金）");
	});
	it("画面を開いたまま日がたった場合は、日付だけを示す", () => {
		expect(textAt("2026-12-24", "2026-12-27T10:00:00+09:00")).toBe("12/25（金）");
	});
});
