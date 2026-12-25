import { act } from "react";
import TestRenderer from "react-test-renderer";
import i18n from "@/lib/i18n";
import { type StoreBenefits, useCouponRestaurants } from "@/features/dishMedia/hooks/useCouponRestaurants";

const DESSERT = { id: "coupon-1", title: "食後のデザート", benefitKind: "item", currency: "JPY", minSpendMinor: 0 };
const DESSERT_LINE = { couponId: "coupon-1", benefit: "食後のデザート", condition: null };
const mockCallBackend = jest.fn();
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));
jest.mock("@/hooks/useAPICall", () => ({ useAPICall: () => ({ callBackend: mockCallBackend }) }));

async function read(ids: string[]) {
	let benefits!: StoreBenefits;
	const Probe = () => {
		benefits = useCouponRestaurants(ids);
		return null;
	};
	await act(async () => void TestRenderer.create(<Probe />));
	return benefits;
}

beforeAll(() => {
	(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
	jest.clearAllMocks();
	i18n.locale = "ja-JP";
});

describe("#2197 店舗ごとの特典の内容", () => {
	it("並んだ店舗をまとめて 1 回だけ問い合わせる（同じ店舗の投稿が 2 つあっても 1 店舗）", async () => {
		mockCallBackend.mockResolvedValue({ items: [{ restaurantId: "b", ...DESSERT }] });
		const benefits = await read(["b", "a", "b"]);
		expect(mockCallBackend).toHaveBeenCalledTimes(1);
		expect(mockCallBackend.mock.calls[0][1].requestPayload).toEqual({ ids: "a,b" });
		expect([...benefits]).toEqual([["b", DESSERT_LINE]]);
	});

	it("割引は、名称が長くても、種類と数値から短い文にする。必要な会計額と初回限定も書く", async () => {
		const title = "平日限定・ご予約のお客様へのお会計割引クーポン";
		mockCallBackend.mockResolvedValue({
			items: [
				{ restaurantId: "a", title, benefitKind: "percent_off", percentBp: 1000, currency: "JPY", minSpendMinor: 5000 },
				{ restaurantId: "b", title, benefitKind: "amount_off", benefitMinor: 500, currency: "JPY", minSpendMinor: 0 },
				{ restaurantId: "c", title: "ビール1杯無料", benefitKind: "item", audience: "first_visit" },
			],
		});
		const benefits = await read(["a", "b", "c"]);
		expect(benefits.get("a")).toMatchObject({ benefit: "会計から10%引き", condition: "会計￥5,000以上（税込）" });
		expect(benefits.get("b")).toMatchObject({ benefit: "会計から￥500引き", condition: null });
		// 必要な会計額を返さない版の API でも、内容は表示する
		expect(benefits.get("c")).toEqual({ couponId: undefined, benefit: "初回限定 ビール1杯無料", condition: null });
	});

	it("同じ店舗に複数あるときは、先頭の 1 件だけを使う", async () => {
		mockCallBackend.mockResolvedValue({
			items: [
				{ restaurantId: "a", ...DESSERT },
				{ restaurantId: "a", title: "ビール1杯無料", benefitKind: "item" },
			],
		});
		expect([...(await read(["a"]))]).toEqual([["a", DESSERT_LINE]]);
	});

	it("店舗がまだ並んでいなければ、問い合わせない", async () => {
		expect((await read([])).size).toBe(0);
		expect(mockCallBackend).not.toHaveBeenCalled();
	});

	it("名称しか返さない版の API では表示しない（割引の内容が分からないため）", async () => {
		mockCallBackend.mockResolvedValue({ items: [{ restaurantId: "a", title: "平日限定のお会計割引クーポン" }] });
		expect((await read(["a"])).size).toBe(0);
	});

	it("取得できなければ、どの店舗にも表示しない", async () => {
		mockCallBackend.mockRejectedValue({ code: "network_error" });
		expect((await read(["a"])).size).toBe(0);
	});
});
