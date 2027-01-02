import { couponHeadline, couponNotes, couponText, sortCoupons, type CouponTerms } from "@/features/booking/lib/coupon";
import { bookingFormat } from "@/features/booking/lib/format";
import i18n from "@/lib/i18n";

const TERMS: CouponTerms = {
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
const textOf = (extra: Partial<CouponTerms> = {}) => couponText({ ...TERMS, ...extra }, bookingFormat("ja-JP"));

beforeEach(() => {
	i18n.locale = "ja-JP";
});

it("割引と、使う前に知っておく条件を 1 つ残らず書く", () => {
	expect(textOf()).toEqual({
		benefit: "会計から￥500割引",
		conditions: ["会計￥3,000以上（税込）", "前回のご利用から30日後に再利用可", "来店日 1月1日(金)〜1月31日(日)"],
	});
	expect(textOf({ benefitKind: "percent_off", benefitMinor: null, percentBp: 1050 }).benefit).toBe("会計から10.5%割引");
	expect(textOf({ benefitKind: "item", perPartyLimit: 4 }).benefit).toBe("無料提供（1組につき4つまで）");
});

it("初回限定の人に «〇日後に再利用可» と書かない。毎回使えるものは何も足さない", () => {
	const linesOf = (extra: Partial<CouponTerms>) => textOf(extra).conditions.slice(1, -1);
	expect(linesOf({ audience: "first_visit" })).toEqual(["初めて来店する方限定"]);
	expect(linesOf({ reuseDays: 3650 })).toEqual(["お一人様1回限り"]);
	expect(linesOf({ reuseDays: 0 })).toEqual([]);
});

describe("#2404 店舗詳細の券", () => {
	const coupon = (extra: Partial<CouponTerms> & { title?: string } = {}) => ({
		id: "c1",
		title: "生ビール1杯無料",
		...TERMS,
		...extra,
	});
	const format = bookingFormat("ja-JP");

	it("割引は種類と数値から、品の提供は名称から、受け取れる内容を 1 行で書く", () => {
		expect(couponHeadline(coupon({ benefitKind: "item", benefitMinor: null }), format)).toBe("生ビール1杯無料");
		expect(couponHeadline(coupon(), format)).toBe("会計から￥500割引");
		expect(
			couponHeadline(coupon({ benefitKind: "percent_off", percentBp: 1000, audience: "first_visit" }), format),
		).toBe("初回限定 会計から10%割引");
	});

	it("必要な会計額と期限を必ず書く。始まる前は、利用できる期間を書く", () => {
		expect(couponNotes(coupon(), format, "2027-01-02")).toEqual(["会計￥3,000以上", "1月31日まで"]);
		expect(couponNotes(coupon({ minSpendMinor: 0 }), format, "2026-12-31")).toEqual(["来店日 1月1日〜1月31日"]);
	});

	it("利用できるものを期限の早い順に、始まる前のものを後に並べる", () => {
		const order = [
			{ id: "later", validFrom: "2027-01-01", validUntil: "2027-02-28" },
			{ id: "notYet", validFrom: "2027-01-10", validUntil: "2027-01-11" },
			{ id: "soon", validFrom: "2027-01-01", validUntil: "2027-01-05" },
		];
		expect(sortCoupons(order, "2027-01-02").map(({ id }) => id)).toEqual(["soon", "later", "notYet"]);
	});
});
