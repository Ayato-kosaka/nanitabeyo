import { describe, expect, it } from "vitest";
import { menuMessages } from "./messages";
import { backAtText, saveEffectText, stockResultText, stockTexts, unsavedText } from "./text";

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
		const resultsOf = (item: Parameters<typeof stockResultText>[1]) =>
			(["available", "today", "lunch", "dinner", "until_back"] as const).map((choice) =>
				stockResultText(choice, item, "12/25", t),
			);
		expect(resultsOf({ stock: "available", soldOutSlots: [], servingSlots: [] })).toEqual([
			undefined,
			"stockResult_todayBoth:12/25",
			"stockResult_lunch:12/25",
			"stockResult_dinner:12/25",
			"soldOutStays",
		]);
		// もう一方が現在売り切れの場合は、販売中に戻ることを示す
		expect(resultsOf({ stock: "until_back", soldOutSlots: [], servingSlots: [] })).toEqual([
			undefined,
			"stockResult_todayBoth:12/25",
			"stockResult_lunchBack:12/25",
			"stockResult_dinnerBack:12/25",
			"soldOutStays",
		]);
		expect(
			stockResultText("today", { stock: "available", soldOutSlots: [], servingSlots: ["lunch"] }, "12/25", t),
		).toBe("stockResult_today:12/25");
	});
});

describe("保存すると、お客様への表示から無くなるもの・変わるものの文", () => {
	const ja = ((key: keyof typeof menuMessages.ja, vars: Record<string, string> = {}) =>
		menuMessages.ja[key].replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? "")) as Parameters<
		typeof saveEffectText
	>[2];
	const shown = { listing: null, isListed: true, hasNote: false } as const;
	const lunchErased = { kind: "erased", lunch: 580, price: null, next: 680 } as const;
	const allErased = { kind: "erased", lunch: 580, price: 680, next: null } as const;
	const lunchOnly = { kind: "limited", slot: "lunch", kept: { slot: "dinner", amount: 680 } } as const;

	it("削除される価格の名前と金額と、その後のお客様への表示を示す", () => {
		expect(saveEffectText(lunchErased, shown, ja)).toBe(
			"保存すると、ランチの価格（580円）が削除され、ランチも 680円になります",
		);
		expect(saveEffectText(allErased, shown, ja)).toBe(
			"保存すると、価格（ランチ 580円・ディナー 680円）が削除され、「価格は店舗にご確認ください」と表示されます",
		);
		expect(saveEffectText({ ...allErased, lunch: null }, { ...shown, hasNote: true }, ja)).toBe(
			"保存すると、価格（680円）が削除され、価格の補足だけが表示されます",
		);
	});
	it("一方の時間帯だけに提供する場合は、お客様への表示と、残る価格を示す", () => {
		expect(saveEffectText(lunchOnly, shown, ja)).toBe(
			"保存すると、お客様には「ランチのみ」と表示されます。ディナーの価格（680円）は残ります",
		);
		expect(saveEffectText({ ...lunchOnly, kept: null }, shown, ja)).toBe(
			"保存すると、お客様には「ランチのみ」と表示されます",
		);
	});
	it("公開の状態が変わる場合は先に示し、価格の削除とは 1 文にまとめる", () => {
		const unpublish = { listing: "unpublish", isListed: false, hasNote: false } as const;
		expect(saveEffectText(null, unpublish, ja)).toBe("保存すると非公開になります");
		expect(saveEffectText(lunchOnly, unpublish, ja)).toBe("保存すると非公開になります");
		expect(saveEffectText(lunchErased, unpublish, ja)).toBe(
			"保存すると非公開になり、ランチの価格（580円）が削除されます",
		);
		expect(saveEffectText(null, { ...shown, listing: "publish" }, ja)).toBe("保存すると公開になります");
	});
	it("お客様に表示していない料理では、お客様への表示を示さない", () => {
		const hidden = { ...shown, isListed: false };
		expect(saveEffectText(allErased, hidden, ja)).toBe(
			"保存すると、価格（ランチ 580円・ディナー 680円）が削除されます",
		);
		expect(saveEffectText(lunchOnly, hidden, ja)).toBeNull();
		expect(saveEffectText(null, shown, ja)).toBeNull();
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
	it("公開の設定は、省略されない先頭に示す", () => {
		expect(unsavedText(["name", "price", "published"], ["lunch"], t)).toBe("publishSetting、priceLunchほか1");
	});
});
