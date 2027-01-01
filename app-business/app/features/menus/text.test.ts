import { describe, expect, it } from "vitest";
import { menuMessages } from "./messages";
import { pauseOf } from "./serving";
import { backAtText, optionText, saveEffectText, stockName, stockResultText, stockTexts, unsavedNames } from "./text";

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
	it("日付が変わり、営業日が変わる前の深夜（午前 0 時から朝 5 時まで）は、«本日» と示す", () => {
		for (const time of ["00:00:00", "01:30:00", "04:59:59"])
			expect(textAt("2026-12-24", `2026-12-25T${time}+09:00`)).toBe("backAtMorning(dayToday(12/25（金）) 5:00)");
		// 直前までは «明日»、朝 5 時からは次の営業日として «明日» と示す
		expect(textAt("2026-12-24", "2026-12-24T23:59:59+09:00")).toBe("backAtMorning(dayTomorrow(12/25（金）) 5:00)");
		expect(textAt("2026-12-25", "2026-12-25T05:00:00+09:00")).toBe("backAtMorning(dayTomorrow(12/26（土）) 5:00)");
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
	it("一方の時間帯の提供を停止している間は、停止中であることと、もう一方の販売状況を示す", () => {
		const pausedOf = (slots: ("lunch" | "dinner")[], item: Parameters<typeof stockTexts>[0], served = slots) => {
			const { parts, until } = stockTexts(item, "12/25", t, pauseOf({ servingSlots: served }, slots));
			return [parts.map(({ text, isSoldOut }) => (isSoldOut ? `[${text}]` : text)), until];
		};
		const onSale = { stock: "available", soldOutSlots: [] } as const;
		expect(pausedOf(["lunch"], onSale, [])).toEqual([["pausedNow_lunch", "onSaleNow_dinner"], null]);
		expect(pausedOf(["lunch"], { stock: "today", soldOutSlots: [] }, [])).toEqual([
			["pausedNow_lunch", "[soldOutNow_dinner]"],
			"soldOutBack_dinner:12/25",
		]);
		// 停止中の時間帯だけの売り切れは、もう一方の販売状況に影響しない
		expect(pausedOf(["lunch"], { stock: "available", soldOutSlots: ["lunch"] }, [])).toEqual([
			["pausedNow_lunch", "onSaleNow_dinner"],
			null,
		]);
		expect(pausedOf(["dinner"], { stock: "until_back", soldOutSlots: [] }, [])[1]).toBe("soldOutStays");
		// 提供する時間帯がすべて停止中の料理は、お客様に表示されない
		expect(pausedOf(["lunch"], onSale)).toEqual([["pausedNow_lunch"], "pausedUntil"]);
		expect(pausedOf(["lunch", "dinner"], onSale, [])).toEqual([["pausedNow_both"], "pausedUntil"]);
	});
	it("一覧の行では、販売状況を 1 つの短い文で示し、ランチだけの売り切れを「販売中」と示さない", () => {
		expect(stockName({ stock: "available", soldOutSlots: [] }, t)).toBe("stockNow_available");
		expect(stockName({ stock: "available", soldOutSlots: ["lunch"] }, t)).toBe("soldOutNow_lunch");
		expect(stockName({ stock: "until_back", soldOutSlots: [] }, t)).toBe("soldOutNow_until_back");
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

describe("サイズ・追加の名前と金額", () => {
	const t = ((key: string, vars: Record<string, string> = {}) =>
		key === "optionIn" ? `${vars.option}（${vars.slot}）` : key) as Parameters<typeof optionText>[1];
	it("加算と減算を符号で示し、差額が無い場合は名前だけとする", () => {
		expect(optionText({ name: "大盛り", priceDelta: 300, servingSlot: null }, t)).toBe("大盛り +300円");
		expect(optionText({ name: "小（3 個）", priceDelta: -100, servingSlot: null }, t)).toBe("小（3 個）−100円");
		expect(optionText({ name: "レモン", priceDelta: 0, servingSlot: null }, t)).toBe("レモン");
	});
	it("時間帯を限定したものは、その時間帯を添える", () => {
		expect(optionText({ name: "ご飯", priceDelta: 150, servingSlot: "lunch" }, t)).toBe("ご飯 +150円（serve_lunch）");
	});
});

describe("保存すると、お客様への表示から無くなるもの・変わるものの文", () => {
	const ja = ((key: keyof typeof menuMessages.ja, vars: Record<string, string> = {}) =>
		menuMessages.ja[key].replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? "")) as Parameters<
		typeof saveEffectText
	>[2];
	const shown = { listing: null, isListed: true } as const;
	const lunchErased = { kind: "erased", lunch: 580, price: null } as const;
	const allErased = { kind: "erased", lunch: 580, price: 680 } as const;
	const lunchOnly = { kind: "limited", slot: "lunch" } as const;

	it("削除される価格の名前と金額を示す。両方の価格が無くなる場合も、金額を省略しない", () => {
		expect(saveEffectText(lunchErased, shown, ja)).toBe("保存すると、ランチの価格（580円）が削除されます");
		expect(saveEffectText({ ...allErased, lunch: null }, shown, ja)).toBe("保存すると、価格（680円）が削除されます");
		expect(saveEffectText(allErased, shown, ja)).toBe(
			"保存すると、ランチの価格（580円）とディナーの価格（680円）が削除されます",
		);
	});
	it("一方の時間帯だけに提供する場合は、お客様への表示を示す", () => {
		expect(saveEffectText(lunchOnly, shown, ja)).toBe("保存すると、お客様に「ランチのみ」と表示されます");
	});
	it("公開の状態が変わる場合は先に示し、価格の削除とは 1 文にまとめる", () => {
		const unpublish = { ...shown, listing: "unpublish", isListed: false } as const;
		const publish = { ...shown, listing: "publish" } as const;
		expect(saveEffectText(null, unpublish, ja)).toBe("保存すると非公開になります");
		expect(saveEffectText(lunchOnly, unpublish, ja)).toBe("保存すると非公開になります");
		expect(saveEffectText(lunchErased, unpublish, ja)).toBe(
			"保存すると非公開になり、ランチの価格（580円）が削除されます",
		);
		expect(saveEffectText(null, publish, ja)).toBe("保存すると公開になります");
		expect(saveEffectText(lunchErased, publish, ja)).toBe("保存すると公開になり、ランチの価格（580円）が削除されます");
		expect(saveEffectText(allErased, publish, ja)).toBe(
			"保存すると公開になり、ランチの価格（580円）とディナーの価格（680円）が削除されます",
		);
	});
	it("お客様に表示していない料理では、お客様への表示を示さない", () => {
		const hidden = { ...shown, isListed: false };
		expect(saveEffectText(allErased, hidden, ja)).toBe(
			"保存すると、ランチの価格（580円）とディナーの価格（680円）が削除されます",
		);
		expect(saveEffectText(lunchOnly, hidden, ja)).toBeNull();
		expect(saveEffectText(null, shown, ja)).toBeNull();
	});
});

describe("保存していない項目の名前", () => {
	const t = ((key: string) => key) as Parameters<typeof unsavedNames>[2];
	it("すべての項目の名前を、画面の上からの順に示す", () => {
		expect(unsavedNames(["name", "category", "slots", "price", "published"], ["lunch"], t)).toEqual([
			"publishSetting",
			"name",
			"category",
			"servingSlots",
			"priceLunch",
		]);
	});
	it("ランチとディナーの両方の価格を変更した場合は、それぞれの名前を示す", () => {
		expect(unsavedNames(["price", "posts"], ["lunch", "dinner"], t)).toEqual(["snsPosts", "priceLunch", "priceDinner"]);
		expect(unsavedNames(["price"], ["price"], t)).toEqual(["price"]);
	});
	it("同じ項目を 2 回示さない", () => {
		expect(unsavedNames(["price", "price"], ["price"], t)).toEqual(["price"]);
	});
});
