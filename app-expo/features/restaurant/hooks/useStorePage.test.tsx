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
	act(() => void TestRenderer.create(<Probe />));
	return result;
}
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));

const RESTAURANT = "00000000-0000-4000-8000-000000000020";
const profileOf = (over: Partial<GetRestaurantProfileResponse>) => ({
	profile: { isManagedByStore: true, isClosed: false, ...over } as GetRestaurantProfileResponse,
	isSettled: true,
});
/** API ごとの返事。予約とクーポンのほかは、どれも «まだ何も登録していない店舗» */
const answer = (state: string) => (endpoint: string) => {
	if (endpoint.endsWith("/booking")) return Promise.resolve({ state });
	if (endpoint.endsWith("/menus")) return Promise.resolve({ menus: [], updatedMs: null });
	if (endpoint.endsWith("/coupons")) return Promise.resolve({ items: [{ id: "c1" }] });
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
		["まだ読み込んでいる", { profile: null, isSettled: false }],
	])("%s店舗では、1 件も問い合わせず、何も加えない", (_, profile) => {
		const result = renderHook(() => useStorePage(RESTAURANT, profile));
		expect(mockCallBackend).not.toHaveBeenCalled();
		expect(result.current).toBeNull();
	});

	it("予約を受け付けている店舗では、押すと予約へ進む。どの投稿を見て来たかも引き継ぐ", async () => {
		mockCallBackend.mockImplementation(answer("open"));
		const post = "00000000-0000-4000-8000-0000000000aa";
		const result = renderHook(() => useStorePage(RESTAURANT, profileOf({}), post));
		expect(result.current?.isSettled).toBe(false);
		await settle();
		expect(result.current?.isSettled).toBe(true);
		expect(result.current?.coupons).toHaveLength(1);
		act(() => result.current?.onReserve?.());
		expect(mockPush).toHaveBeenCalledWith(
			expect.objectContaining({
				pathname: "/[locale]/restaurant/[restaurantId]/reserve",
				params: expect.objectContaining({ restaurantId: RESTAURANT, post }),
			}),
		);
	});

	it("写真は代表写真を先頭にし、押した位置から開く", async () => {
		mockCallBackend.mockImplementation(answer("off"));
		const result = renderHook(() => useStorePage(RESTAURANT, profileOf({})));
		await settle();
		expect(result.current?.photos.map(({ id }) => id)).toEqual(["p0", "p1"]);
		act(() => result.current?.onOpenPhoto(1));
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
			expect(result.current?.onReserve).toBeNull();
			expect(result.current?.coupons).toEqual([]);
		},
	);

	it("API が応答しなくても、店舗詳細はこれまでどおり使える", async () => {
		mockCallBackend.mockRejectedValue(new Error("down"));
		const result = renderHook(() => useStorePage(RESTAURANT, profileOf({})));
		await settle();
		expect(result.current).toMatchObject({ onReserve: null, coupons: [], menus: null, photos: [], isSettled: true });
	});
});
