import type { GetRestaurantProfileResponse } from "@shared/api/v1/res";
import { act } from "react";
import TestRenderer from "react-test-renderer";
import { useStorePage } from "@/features/restaurant/hooks/useStorePage";

const mockCallBackend = jest.fn();
const mockPush = jest.fn();
jest.mock("@/hooks/useAPICall", () => ({ useAPICall: () => ({ callBackend: mockCallBackend }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/hooks/useLogger", () => ({ useLogger: () => ({ logFrontendEvent: jest.fn() }) }));
jest.mock("@/hooks/useHaptics", () => ({ useHaptics: () => ({ lightImpact: jest.fn() }) }));
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));

/** フックを 1 つだけ描き、いまの返り値を読めるようにする */
function renderHook<T>(use: () => T) {
	const result = {} as { current: T };
	const Probe = () => {
		result.current = use();
		return null;
	};
	act(() => void trees.push(TestRenderer.create(<Probe />)));
	return result;
}
const trees: TestRenderer.ReactTestRenderer[] = [];
afterEach(() => act(() => trees.splice(0).forEach((tree) => tree.unmount())));
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));

const RESTAURANT = "00000000-0000-4000-8000-000000000020";
const profileOf = (over: Partial<GetRestaurantProfileResponse>) => ({
	profile: { isManagedByStore: true, isClosed: false, ...over } as GetRestaurantProfileResponse,
	isSettled: true,
	hasFailed: false,
	reload: jest.fn(),
});
const LOADING = { profile: null, isSettled: false, hasFailed: false, reload: jest.fn() };
/** API ごとの返事。予約とクーポンのほかは、どれも «まだ何も登録していない店舗» */
const answer = (state: string) => (endpoint: string) => {
	if (endpoint.endsWith("/booking")) return Promise.resolve({ state, timeZone: "Asia/Seoul" });
	if (endpoint.endsWith("/menus")) return Promise.resolve({ menus: [], updatedMs: null });
	if (endpoint.endsWith("/coupons"))
		return Promise.resolve({ items: [{ id: "c1", validFrom: "2026-01-01", validUntil: "2026-12-31" }] });
	if (endpoint.endsWith("/photos")) return Promise.resolve({ cover: { id: "p0" }, photos: [{ id: "p1" }] });
	return Promise.resolve([]);
};

beforeAll(() => {
	(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => jest.clearAllMocks());

describe("#2235 店舗詳細に加える内容", () => {
	it.each([
		["店舗側の機能を使っていない", profileOf({ isManagedByStore: false })],
		["使っているかどうかを返さない版の API の", profileOf({ isManagedByStore: undefined })],
		["閉店した", profileOf({ isClosed: true })],
		["まだ読み込んでいる", LOADING],
	])("%s店舗では、1 件も問い合わせず、何も加えない", (_, profile) => {
		const result = renderHook(() => useStorePage(RESTAURANT, profile));
		expect(mockCallBackend).not.toHaveBeenCalled();
		expect(result.current.page).toBeNull();
	});

	it("予約を受け付けている店舗では、押すと予約へ進む。どの投稿を見て来たかも引き継ぐ", async () => {
		mockCallBackend.mockImplementation(answer("open"));
		const post = "00000000-0000-4000-8000-0000000000aa";
		const result = renderHook(() => useStorePage(RESTAURANT, profileOf({}), post));
		expect(result.current.page?.isSettled).toBe(false);
		await settle();
		expect(result.current.page?.isSettled).toBe(true);
		expect(result.current.page?.coupons).toHaveLength(1);
		expect(result.current.page?.timeZone).toBe("Asia/Seoul");
		expect(result.current.page?.closedReason).toBeNull();
		act(() => result.current.page?.onReserve?.());
		expect(mockPush).toHaveBeenCalledWith(
			expect.objectContaining({
				pathname: "/[locale]/restaurant/[restaurantId]/reserve",
				params: expect.objectContaining({ restaurantId: RESTAURANT, post }),
			}),
		);
		// 特典から進んだ場合は、その特典を選んだ状態で予約を始める
		act(() => result.current.page?.onReserve?.("c1"));
		expect(mockPush.mock.lastCall[0].params).toMatchObject({ restaurantId: RESTAURANT, coupon: "c1" });
	});

	it("写真は代表写真を先頭にし、押した位置から開く", async () => {
		mockCallBackend.mockImplementation(answer("off"));
		const result = renderHook(() => useStorePage(RESTAURANT, profileOf({})));
		await settle();
		expect(result.current.page?.photos.map(({ id }) => id)).toEqual(["p0", "p1"]);
		act(() => result.current.page?.onOpenPhoto(1));
		expect(mockPush.mock.calls[0][0]).toMatchObject({
			pathname: "/[locale]/restaurant/[restaurantId]/photos",
			params: { initialIndex: "1" },
		});
	});

	it.each(["off", "paused"])(
		"予約を受け付けていない・停止している店舗（%s）では、予約のボタンも、予約で使うクーポンも表示しない",
		async (state) => {
			mockCallBackend.mockImplementation(answer(state));
			const result = renderHook(() => useStorePage(RESTAURANT, profileOf({})));
			await settle();
			expect(result.current.page?.onReserve).toBeNull();
			expect(result.current.page?.closedReason).toBe(state);
			expect(result.current.page?.coupons).toEqual([]);
		},
	);

	it("通信に失敗しても、店舗詳細はこれまでどおり使える。「予約する」は残し、次の画面で案内する", async () => {
		mockCallBackend.mockRejectedValue(new Error("down"));
		const result = renderHook(() => useStorePage(RESTAURANT, profileOf({})));
		await settle();
		expect(result.current.page).toMatchObject({
			coupons: [],
			menus: null,
			photos: [],
			timeZone: null,
			isSettled: true,
		});
		expect(result.current.page?.onReserve).toEqual(expect.any(Function));
	});

	it("予約の窓口が無い店舗（404）では、「予約する」を表示しない", async () => {
		mockCallBackend.mockRejectedValue(Object.assign(new Error("NOT_FOUND"), { status: 404 }));
		const result = renderHook(() => useStorePage(RESTAURANT, profileOf({})));
		await settle();
		expect(result.current.page?.onReserve).toBeNull();
	});

	describe("#2235 一部だけ取得できなかった場合", () => {
		const failing = (part: string, status: number) => (endpoint: string) =>
			endpoint.endsWith(part) ? Promise.reject(Object.assign(new Error("down"), { status })) : answer("open")(endpoint);

		it("クーポンだけを取得できない場合は、失敗を示し、再試行ではクーポンだけを取得し直す", async () => {
			mockCallBackend.mockImplementation(failing("/coupons", 500));
			const result = renderHook(() => useStorePage(RESTAURANT, profileOf({})));
			await settle();
			expect(result.current).toMatchObject({ hasFailed: true, hasCouponFailed: true });
			expect(result.current.page?.onReserve).toEqual(expect.any(Function));

			mockCallBackend.mockClear();
			mockCallBackend.mockImplementation(answer("open"));
			act(() => result.current.retry());
			await settle();
			expect(mockCallBackend.mock.calls.map(([endpoint]) => endpoint)).toEqual([
				`v1/restaurants/${RESTAURANT}/coupons`,
			]);
			expect(result.current).toMatchObject({ hasFailed: false, hasCouponFailed: false });
			expect(result.current.page?.coupons).toHaveLength(1);
		});

		it("メニューだけを取得できない場合は、クーポンの失敗とはしない", async () => {
			mockCallBackend.mockImplementation(failing("/menus", 503));
			const result = renderHook(() => useStorePage(RESTAURANT, profileOf({})));
			await settle();
			expect(result.current).toMatchObject({ hasFailed: true, hasCouponFailed: false });
		});

		it("受付の状況だけを取得できない場合は、「予約する」を残し、失敗とはしない。再試行では取得し直す", async () => {
			mockCallBackend.mockImplementation(failing("/booking", 500));
			const result = renderHook(() => useStorePage(RESTAURANT, profileOf({})));
			await settle();
			expect(result.current.hasFailed).toBe(false);
			expect(result.current.page?.onReserve).toEqual(expect.any(Function));
			mockCallBackend.mockClear();
			act(() => result.current.retry());
			await settle();
			expect(mockCallBackend).toHaveBeenCalledTimes(1);
		});

		it("店舗の基本情報を取得できない場合は、クーポンの有無も分からない。再試行では基本情報を取得し直す", () => {
			const reload = jest.fn();
			const result = renderHook(() =>
				useStorePage(RESTAURANT, { profile: null, isSettled: true, hasFailed: true, reload }),
			);
			expect(result.current).toMatchObject({ page: null, hasFailed: true, hasCouponFailed: true });
			act(() => result.current.retry());
			expect(reload).toHaveBeenCalledTimes(1);
		});

		it("API が未提供の間（404）は、失敗とはしない", async () => {
			mockCallBackend.mockImplementation(failing("/coupons", 404));
			const result = renderHook(() => useStorePage(RESTAURANT, profileOf({})));
			await settle();
			expect(result.current).toMatchObject({ hasFailed: false, hasCouponFailed: false });
		});
	});

	it("店舗側の機能を使っているかが分からない間は、1.5 秒まで待つ", () => {
		jest.useFakeTimers();
		try {
			const result = renderHook(() => useStorePage(RESTAURANT, LOADING));
			expect(result.current.isPending).toBe(true);
			act(() => void jest.advanceTimersByTime(1500));
			expect(result.current.isPending).toBe(false);
		} finally {
			jest.useRealTimers();
		}
	});
});
