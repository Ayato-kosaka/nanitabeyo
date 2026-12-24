import { describe, expect, it } from "vitest";
import { fromFieldTranslations, newDraft, periodError, toBody, toFieldTranslations, toMoment } from "./draft";

const TOKYO = "Asia/Tokyo";
const at = (text: string) => Date.parse(text);

describe("お知らせの掲載期間", () => {
	it("作成した時刻から始まり、30 日後の終わりまで掲載する", () => {
		const draft = newDraft(at("2026-12-24T10:17:00Z"), TOKYO);
		expect(draft.starts).toEqual({ date: "2026-12-24", minute: 19 * 60 });
		expect(draft.ends).toEqual({ date: "2027-01-23", minute: 1440 });
		expect(toBody(draft, TOKYO)).toMatchObject({
			startsMs: at("2026-12-24T19:00:00+09:00"),
			endsMs: at("2027-01-24T00:00:00+09:00"),
		});
	});
	it("日の終わりは、翌日の 0:00 ではなく 24:00 として開き直す", () => {
		expect(toMoment(at("2027-01-04T00:00:00+09:00"), TOKYO, true)).toEqual({ date: "2027-01-03", minute: 1440 });
		expect(toMoment(at("2027-01-04T00:00:00+09:00"), TOKYO)).toEqual({ date: "2027-01-04", minute: 0 });
	});
	it("順序の誤りと、長すぎる期間を区別する", () => {
		const draft = newDraft(at("2026-12-24T03:00:00Z"), TOKYO);
		expect(periodError(draft, TOKYO)).toBeNull();
		expect(periodError({ ...draft, ends: { date: "2026-12-24", minute: 720 } }, TOKYO)).toBe("order");
		expect(periodError({ ...draft, ends: { date: "2028-01-01", minute: 1440 } }, TOKYO)).toBe("length");
	});
});

it("翻訳の入力欄との出入りで、内容も «自動翻訳» も変わらない", () => {
	const news = { en: { title: "Holiday hours", body: "Closed" }, ko: { title: "안내", isDraft: true } };
	expect(fromFieldTranslations(toFieldTranslations(news))).toEqual(news);
	expect(fromFieldTranslations({ en: { name: "", description: "" } })).toEqual({});
});
