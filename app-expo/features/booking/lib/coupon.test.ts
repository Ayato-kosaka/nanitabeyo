import { couponText, type CouponTerms } from "@/features/booking/lib/coupon";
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
