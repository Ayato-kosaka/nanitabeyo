import { act } from "react";
import TestRenderer from "react-test-renderer";
import { type CouponTitles, useCouponRestaurants } from "@/features/dishMedia/hooks/useCouponRestaurants";

const mockCallBackend = jest.fn();
jest.mock("@/hooks/useAPICall", () => ({ useAPICall: () => ({ callBackend: mockCallBackend }) }));

async function read(ids: string[]) {
	let titles!: CouponTitles;
	const Probe = () => {
		titles = useCouponRestaurants(ids);
		return null;
	};
	await act(async () => void TestRenderer.create(<Probe />));
	return titles;
}

beforeAll(() => {
	(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => jest.clearAllMocks());

describe("#2197 クーポンがある店", () => {
	it("並んだ店をまとめて 1 回だけ問い合わせる（同じ店の投稿が 2 つあっても 1 店）", async () => {
		mockCallBackend.mockResolvedValue({ items: [{ restaurantId: "b", title: "食後のデザート" }] });
		const titles = await read(["b", "a", "b"]);
		expect(mockCallBackend).toHaveBeenCalledTimes(1);
		expect(mockCallBackend.mock.calls[0][1].requestPayload).toEqual({ ids: "a,b" });
		expect([...titles]).toEqual([["b", "食後のデザート"]]);
	});

	it("店がまだ並んでいなければ、問い合わせない", async () => {
		expect((await read([])).size).toBe(0);
		expect(mockCallBackend).not.toHaveBeenCalled();
	});

	it("取れなければ、どの店にも表示しない", async () => {
		mockCallBackend.mockRejectedValue({ code: "network_error" });
		expect((await read(["a"])).size).toBe(0);
	});
});
