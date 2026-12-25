import { couponNote, couponTeaser, couponText, sortCoupons, type CouponTerms } from "@/features/booking/lib/coupon";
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
		terms: "会計￥3,000以上（税込）・前回のご利用から30日後に再利用可",
		period: "来店日 1月1日(金)〜1月31日(日)",
	});
	expect(textOf(PERCENT).headline).toBe("会計から10.5%引き");
});

it("品の提供では、名称がそのまま内容になる。同じ文を 2 回書かない", () => {
	expect(textOf({ title: "ビール1杯無料", benefitKind: "item", benefitMinor: null, perPartyLimit: 4 })).toMatchObject({
		headline: "ビール1杯無料",
		name: null,
		terms: "会計￥3,000以上（税込）・1組に\u2060つき4つまで・前回のご利用から30日後に再利用可",
	});
});

it("初回限定の人に «〇日後に再利用可» と書かない。毎回使えるものは何も足さない", () => {
	const termsOf = (extra: Partial<CouponTerms>) => textOf({ minSpendMinor: 0, ...extra }).terms;
	expect(termsOf({ audience: "first_visit" })).toBe("初めて来店する方限定");
	expect(termsOf({ reuseDays: 3650 })).toBe("お一人様1回限り");
	expect(termsOf({ reuseDays: 0 })).toBeNull();
});

describe("#2234 店舗提案のカードのクーポン券", () => {
	const teaserOf = (extra: object) => couponTeaser({ ...TERMS, ...extra }, bookingFormat("ja-JP"));

	it("受け取れる内容と、利用に必要な会計額を書く。会計額の条件が無ければ、何も付けない", () => {
		const beer = { benefitKind: "item", title: "ビール1杯無料" };
		expect(teaserOf(beer)).toEqual({ benefit: "ビール1杯無料", condition: "会計￥3,000以上（税込）" });
		expect(teaserOf({ ...beer, minSpendMinor: 0 })).toEqual({ benefit: "ビール1杯無料", condition: null });
		expect(teaserOf({ ...PERCENT, minSpendMinor: 5000 })).toEqual({
			benefit: "会計から10.5%引き",
			condition: "会計￥5,000以上（税込）",
		});
		expect(teaserOf({ ...PERCENT, audience: "first_visit", minSpendMinor: 0 })).toEqual({
			benefit: "初回限定 会計から10.5%引き",
			condition: null,
		});
	});

	it("名称しか返さない版の API では、割引の内容が分からないため表示しない", () => {
		expect(couponTeaser({ title: "平日限定のお会計割引クーポン" }, bookingFormat("ja-JP"))).toBeNull();
	});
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

describe("#2235 店舗詳細のクーポン券に書く、利用の条件", () => {
	const noteOf = (extra: object, today = "2027-01-10") =>
		couponNote({ ...TERMS, id: "c1", ...extra }, bookingFormat("ja-JP"), today);

	it("必要な会計額と期限を書く。会計額の条件が無ければ、期限だけを書く", () => {
		expect(noteOf({})).toBe("会計￥3,000以上（税込）・1/31まで");
		expect(noteOf({ minSpendMinor: 0 })).toBe("1/31まで");
	});

	it("始まる前のクーポンでは、利用できる来店日の期間を書く（期限だけでは、すぐに利用できると読めるため）", () => {
		expect(noteOf({ minSpendMinor: 0 }, "2026-12-25")).toBe("来店日 1月1日(金)〜1月31日(日)");
	});
});

describe("#2234 割引の文は、どの言語でも店舗提案のクーポン券に、省略せずに収まる", () => {
	/** 幅 360 の画面で、券の左の「クーポン」・矢印・余白を除いた幅。内容は 15px、条件は 11px で、それぞれ 2 行まで */
	const LINE = 196;
	// 結合文字は幅を持たない。全角は 1 文字分、空白とアラビア文字は字幅が狭い
	const widthOf = (text: string, size: number) =>
		[...text.replace(/\p{M}/gu, "")].reduce(
			(sum, char) =>
				sum +
				size *
					(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}：￥（）]/u.test(char)
						? 1
						: /\p{Script=Arabic}/u.test(char)
							? 0.5
							: /\s/u.test(char)
								? 0.3
								: 0.56),
			0,
		);
	const cases = ["ja-JP", "en-US", "ko-KR", "zh-CN", "ar-SA", "es-ES", "fr-FR", "hi-IN"].flatMap((locale) =>
		[{ benefitMinor: 1000 }, PERCENT].flatMap((benefit) =>
			[{}, { audience: "first_visit", minSpendMinor: 0 } as const].map((terms) => ({ locale, ...benefit, ...terms })),
		),
	);
	it.each(cases)("%o", ({ locale, ...extra }) => {
		i18n.locale = locale;
		const { benefit, condition } = couponTeaser({ ...TERMS, ...extra }, bookingFormat(locale))!;
		expect(`${benefit}${condition}`).not.toContain("missing");
		// 2 行目は語の途中で改行しないため、2 行分より 1 割少なく見積もる
		expect({ benefit, isFit: widthOf(benefit, 15) <= LINE * 1.8 }).toEqual({ benefit, isFit: true });
		expect({ condition, isFit: widthOf(condition ?? "", 11) <= LINE * 1.8 }).toEqual({ condition, isFit: true });
	});
});
