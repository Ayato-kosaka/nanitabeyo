import { couponHeadline, couponText, sortCoupons, type CouponTerms } from "@/features/booking/lib/coupon";
import { bookingFormat } from "@/features/booking/lib/format";
import i18n from "@/lib/i18n";

const TERMS: CouponTerms & { title: string } = {
	title: "平日ランチ応援クーポン",
	benefitKind: "amount_off",
	benefitMinor: 500,
	percentBp: null,
	currency: "JPY",
	minSpendMinor: 3000,
	perPartyLimit: 1,
	audience: "all",
	reuseDays: 30,
	validFrom: "2027-01-01",
	validUntil: "2027-01-31",
};
const PERCENT = { benefitKind: "percent_off", benefitMinor: null, percentBp: 1050 } as const;
const textOf = (extra: Partial<typeof TERMS> = {}) => couponText({ ...TERMS, ...extra }, bookingFormat("ja-JP"));

afterEach(() => {
	i18n.locale = "ja-JP";
});
beforeEach(() => {
	i18n.locale = "ja-JP";
});

it("割引では、内容・店舗が付けた名称・使う前に知っておく条件を 1 つ残らず書く", () => {
	expect(textOf()).toEqual({
		headline: "会計から￥500引き",
		name: "平日ランチ応援クーポン",
		conditions: ["会計￥3,000以上（税込）", "前回のご利用から30日後に再利用可", "来店日 1月1日(金)〜1月31日(日)"],
	});
	expect(textOf(PERCENT).headline).toBe("会計から10.5%引き");
});

it("品の提供では、名称がそのまま内容になる。同じ文を 2 回書かない", () => {
	expect(textOf({ title: "ビール1杯無料", benefitKind: "item", benefitMinor: null, perPartyLimit: 4 })).toMatchObject({
		headline: "ビール1杯無料",
		name: null,
		conditions: expect.arrayContaining(["1組につき4つまで"]),
	});
});

it("初回限定の人に «〇日後に再利用可» と書かない。毎回使えるものは何も足さない", () => {
	const linesOf = (extra: Partial<CouponTerms>) => textOf(extra).conditions.slice(1, -1);
	expect(linesOf({ audience: "first_visit" })).toEqual(["初めて来店する方限定"]);
	expect(linesOf({ reuseDays: 3650 })).toEqual(["お一人様1回限り"]);
	expect(linesOf({ reuseDays: 0 })).toEqual([]);
});

it("いま使えるものを終了日の早い順に置き、始まる前のものを後ろに続ける", () => {
	const coupon = (id: string, validFrom: string, validUntil: string) => ({ id, validFrom, validUntil });
	const sorted = sortCoupons(
		[
			coupon("later", "2027-01-05", "2027-01-06"),
			coupon("long", "2026-12-01", "2027-03-31"),
			coupon("soon", "2027-01-01", "2027-01-10"),
		],
		"2027-01-01",
	);
	expect(sorted.map(({ id }) => id)).toEqual(["soon", "long", "later"]);
});

describe("#2234 割引の文は、どの言語でも店舗提案のカードの 1 行に収まる", () => {
	/** 幅 390 の画面で、右の操作列とアイコンを除いた文字の幅。文字は 13px */
	const LINE = 266;
	const SIZE = 13;
	// 結合文字は幅を持たない。全角は 1 文字分、アラビア文字は字幅が狭い
	const widthOf = (text: string) =>
		[...text.replace(/\p{M}/gu, "")].reduce(
			(sum, char) =>
				sum +
				SIZE *
					(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}：￥]/u.test(char)
						? 1
						: /\p{Script=Arabic}/u.test(char)
							? 0.5
							: 0.56),
			0,
		);
	const cases = ["ja-JP", "en-US", "ko-KR", "zh-CN", "ar-SA", "es-ES", "fr-FR", "hi-IN"].flatMap((locale) =>
		[{ benefitMinor: 1000 }, PERCENT].flatMap((benefit) =>
			(["all", "first_visit"] as const).map((audience) => ({ locale, benefit, audience })),
		),
	);
	it.each(cases)("$locale $benefit $audience", ({ locale, benefit, audience }) => {
		i18n.locale = locale;
		const line = couponHeadline({ ...TERMS, ...benefit, audience }, bookingFormat(locale));
		expect(line).not.toContain("missing");
		expect({ line, isFit: widthOf(line) <= LINE }).toEqual({ line, isFit: true });
	});
});
