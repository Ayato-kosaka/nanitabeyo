/*
#2404 店舗詳細が、いつ・何を問い合わせるかを固定する。
- 店舗側の機能を使っていない店では、予約・クーポン・写真・お知らせを問い合わせない
- 受付の状況を取得できない間も «予約する» を残す。止めている店ではクーポンを出さない
- 配置が決まるまで待つのは 1.5 秒まで
*/
import React, { act } from "react";
import TestRenderer from "react-test-renderer";
import type { GetRestaurantProfileResponse } from "@shared/api/v1/res";

const mockCallBackend = jest.fn();
jest.mock("@/hooks/useAPICall", () => ({ useAPICall: () => ({ callBackend: mockCallBackend }) }));
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));

import { useRestaurantDishes } from "@/features/restaurant/hooks/useRestaurantDishes";
import type { RestaurantProfileState } from "@/features/restaurant/hooks/useRestaurantProfile";
import { useStorePage } from "@/features/restaurant/hooks/useStorePage";
import i18n from "@/lib/i18n";
import { useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const profileOf = (
	profile: Partial<GetRestaurantProfileResponse> | null,
	isSettled = true,
): RestaurantProfileState => ({
	profile: profile as GetRestaurantProfileResponse | null,
	isSettled,
	hasFailed: false,
	reload: jest.fn(),
});
const MANAGED = profileOf({ isManagedByStore: true, isClosed: false });
const COUPON = { id: "c", validFrom: "2000-01-01", validUntil: "2999-12-31" };
const respond = (booking: unknown) => async (path: string) => {
	const part = path.split("/").pop();
	if (part === "booking") {
		if (booking instanceof Error || (booking as { status?: number }).status) throw booking;
		return booking;
	}
	return { coupons: { items: [COUPON] }, photos: { cover: null, photos: [] }, news: [] }[part!];
};
const store = (state: "open" | "paused", pausedUntilMs: number | null = null) => ({
	state,
	timeZone: "Asia/Tokyo",
	pausedUntilMs,
});

let tree: TestRenderer.ReactTestRenderer;
const run = async <T,>(useHook: () => T): Promise<() => T> => {
	let latest!: T;
	const Probe = () => {
		latest = useHook();
		return null;
	};
	await act(async () => {
		tree = TestRenderer.create(<Probe />);
	});
	return () => latest;
};
const called = () => mockCallBackend.mock.calls.map(([path]) => String(path).split("/").pop());

beforeEach(() => {
	mockCallBackend.mockReset();
	i18n.locale = "ja-JP";
});
afterEach(async () => {
	await act(async () => tree.unmount());
});

describe("useStorePage", () => {
	it.each([
		["店舗側の機能を使っていない店", profileOf({ isManagedByStore: false, isClosed: false })],
		["閉店した店", profileOf({ isManagedByStore: true, isClosed: true })],
	])("%s では 1 件も問い合わせない", async (_name, profile) => {
		const latest = await run(() => useStorePage("r1", profile));
		expect(mockCallBackend).not.toHaveBeenCalled();
		expect(latest()).toMatchObject({ isPending: false, hasFailed: false, page: { canReserve: false, coupons: [] } });
	});

	it("予約を受けている店は «予約する» とクーポンを出し、最初に空いている日と店のタイムゾーンを渡す", async () => {
		mockCallBackend.mockImplementation(
			respond({ ...store("open"), next: { date: "2027-01-08", partySize: 2, slots: [] } }),
		);
		const latest = await run(() => useStorePage("r1", MANAGED));
		expect(called().sort()).toEqual(["booking", "coupons", "news", "photos"]);
		expect(latest().page).toMatchObject({ canReserve: true, closedReason: null, timeZone: "Asia/Tokyo" });
		expect(latest().page.firstOpen).toMatchObject({ date: "2027-01-08", partySize: 2 });
		expect(latest().page.coupons).toHaveLength(1);
	});

	it.each([
		[store("paused"), "現在、ネット予約を停止しています"],
		[
			store("paused", Date.UTC(2027, 0, 4, 3)),
			"現在、ネット予約を停止しています。1月4日(月) 12:00ごろに受付を再開します。",
		],
		[{ state: "off" }, "ネット予約は受け付けていません"],
	])("受け付けていない店は、理由を出し、予約とクーポンを出さない（%j）", async (booking, reason) => {
		mockCallBackend.mockImplementation(respond(booking));
		const latest = await run(() => useStorePage("r1", MANAGED));
		expect(latest().page).toMatchObject({ canReserve: false, closedReason: reason, coupons: [] });
	});

	it("受付の状況を取得できない間も «予約する» を残す。API が無い（404）ときは出さない", async () => {
		mockCallBackend.mockImplementation(respond({ code: "http_error", status: 500 }));
		expect((await run(() => useStorePage("r1", MANAGED)))().page.canReserve).toBe(true);
		await act(async () => tree.unmount());
		mockCallBackend.mockImplementation(respond({ code: "http_error", status: 404 }));
		expect((await run(() => useStorePage("r1", MANAGED)))().page.canReserve).toBe(false);
	});

	it("返事が無いまま 1.5 秒を過ぎたら、分かっている内容だけで出す", async () => {
		jest.useFakeTimers();
		mockCallBackend.mockReturnValue(new Promise(() => {}));
		const latest = await run(() => useStorePage("r1", MANAGED));
		act(() => jest.advanceTimersByTime(1400));
		expect(latest().isPending).toBe(true);
		act(() => jest.advanceTimersByTime(200));
		expect(latest().isPending).toBe(false);
		jest.useRealTimers();
	});
});

describe("useRestaurantDishes", () => {
	it("再生画面で投稿者をブロックしたら、取り直す（ブロックした人の写真を残さない）", async () => {
		mockCallBackend.mockResolvedValue({ cards: [], priceList: [], filters: [] });
		await run(() => useRestaurantDishes("r1"));
		expect(mockCallBackend).toHaveBeenCalledTimes(1);
		expect(mockCallBackend.mock.calls[0]).toMatchObject([
			"v1/restaurants/r1/dishes",
			{ requestPayload: { lang: "ja" } },
		]);

		await act(async () => useDishMediaEntriesStore.setState({ deletedIds: { a: "blocked" } }));
		expect(mockCallBackend).toHaveBeenCalledTimes(2);
	});
});
