import { describe, expect, it } from "vitest";
import { backDayText, stockTexts } from "./text";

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

describe("販売状況の文", () => {
	const t = ((key: string, vars?: { date?: string }) => (vars?.date ? `${key}:${vars.date}` : key)) as Parameters<
		typeof stockTexts
	>[2];
	const textsOf = (stock: "available" | "today" | "until_back", soldOutSlots: ("lunch" | "dinner")[] = []) => {
		const { parts, until } = stockTexts({ stock, soldOutSlots }, "12/25", t);
		return [parts.map(({ text, isSoldOut }) => (isSoldOut ? `[${text}]` : text)), until];
	};
	it("一方の時間帯だけの売り切れは、もう一方が販売中であることと、戻る時間帯を示す", () => {
		expect(textsOf("available", ["lunch"])).toEqual([
			["[soldOutNow_lunch]", "onSaleNow_dinner"],
			"soldOutBack_lunch:12/25",
		]);
		expect(textsOf("available", ["dinner"])).toEqual([
			["onSaleNow_lunch", "[soldOutNow_dinner]"],
			"soldOutBack_dinner:12/25",
		]);
	});
	it("料理の全体の売り切れは、自動で戻るかを示す。販売中の料理には、戻る時点が無い", () => {
		expect(textsOf("today", ["lunch", "dinner"])).toEqual([["[soldOutNow_today]"], "soldOutBack:12/25"]);
		expect(textsOf("until_back")).toEqual([["[soldOutNow_until_back]"], "soldOutStays"]);
		expect(textsOf("available")).toEqual([["stockNow_available"], null]);
	});
});
