import { describe, expect, it } from "vitest";
import { backAtText, stockResultText, stockTexts, unsavedText } from "./text";

const t = ((key: string, vars: Record<string, string>) =>
	`${key}(${Object.values(vars).join(" ")})`) as unknown as Parameters<typeof backAtText>[3];
const textAt = (serviceDate: string, now: string, dayEndHour = 29) =>
	backAtText(serviceDate, Date.parse(now), { timeZone: "Asia/Tokyo", dayEndHour }, t);

describe("本日売り切れが販売中に戻る時点", () => {
	it("営業中は、翌日を「明日」と示し、店舗が設定した営業日の切り替えの時刻を添える", () => {
		expect(textAt("2026-12-24", "2026-12-24T19:10:00+09:00")).toBe("backAtMorning(dayTomorrow(12/25（金）) 5:00)");
		expect(textAt("2026-12-24", "2026-12-24T19:10:00+09:00", 30)).toContain("6:00");
	});
	it("切り替えが朝ではない店舗では、時刻だけを添える", () => {
		expect(textAt("2026-12-24", "2026-12-24T19:10:00+09:00", 24)).toBe("backAt(dayTomorrow(12/25（金）) 0:00)");
		expect(textAt("2026-12-24", "2026-12-24T19:10:00+09:00", 36)).toBe("backAt(dayTomorrow(12/25（金）) 12:00)");
	});
	it("日付が変わり、営業日が変わる前の深夜は、«本日» と示す", () => {
		expect(textAt("2026-12-24", "2026-12-25T01:30:00+09:00")).toBe("backAtMorning(dayToday(12/25（金）) 5:00)");
	});
	it("画面を開いたまま日がたった場合は、日付だけを示す", () => {
		expect(textAt("2026-12-24", "2026-12-27T10:00:00+09:00")).toBe("backAtMorning(12/25（金） 5:00)");
	});
});

describe("販売状況の文", () => {
	const t = ((key: string, vars?: { at?: string }) => (vars?.at ? `${key}:${vars.at}` : key)) as Parameters<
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
	it("選択肢には、選択した後の結果を添える。販売中は、名前だけで結果が分かるため添えない", () => {
		const results = (["available", "today", "lunch", "dinner", "until_back"] as const).map((choice) =>
			stockResultText(choice, "12/25", t),
		);
		expect(results).toEqual([
			undefined,
			"stockResult_today:12/25",
			"stockResult_lunch:12/25",
			"stockResult_dinner:12/25",
			"soldOutStays",
		]);
	});
});

describe("保存していない項目の名前", () => {
	const t = ((key: string, vars?: { list: string; n?: number }) =>
		key === "unsavedAnd" ? "、" : vars ? `${vars.list}${vars.n ? `ほか${vars.n}` : ""}` : key) as Parameters<
		typeof unsavedText
	>[2];
	it("2 項目までは名前を並べ、3 項目以上は先頭の 2 項目と残りの件数を示す", () => {
		expect(unsavedText(["price"], ["lunch"], t)).toBe("priceLunch");
		expect(unsavedText(["name", "price"], ["lunch"], t)).toBe("priceLunch、name");
		expect(unsavedText(["name", "price", "category"], ["lunch"], t)).toBe("priceLunch、nameほか1");
	});
	it("ランチとディナーの両方の価格を変更した場合は、2 項目として数える", () => {
		expect(unsavedText(["price", "posts"], ["lunch", "dinner"], t)).toBe("priceLunch、priceDinnerほか1");
		expect(unsavedText(["price"], ["price"], t)).toBe("price");
	});
});
