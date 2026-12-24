import type { GetRestaurantProfileResponse } from "@shared/api/v1/res";
import { act } from "react";
import TestRenderer from "react-test-renderer";
import { useStoreSlots } from "@/features/restaurant/hooks/useStoreSlots";

const mockCallBackend = jest.fn();
const mockPush = jest.fn();
jest.mock("@/hooks/useAPICall", () => ({ useAPICall: () => ({ callBackend: mockCallBackend }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/hooks/useLogger", () => ({ useLogger: () => ({ logFrontendEvent: jest.fn() }) }));
jest.mock("@/hooks/useHaptics", () => ({ useHaptics: () => ({ lightImpact: jest.fn() }) }));
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));
jest.mock("@/contexts/ThemeProvider", () => ({ useThemedStyles: () => ({}), useAppTheme: () => ({ colors: {} }) }));

/** フックを 1 つだけ描き、いまの返り値を読めるようにする */
function renderHook<T>(use: () => T) {
	const result = {} as { current: T };
	const Probe = () => {
		result.current = use();
		return null;
	};
	let tree!: TestRenderer.ReactTestRenderer;
	act(() => {
		tree = TestRenderer.create(<Probe />);
	});
	return { result, unmount: () => act(() => tree.unmount()) };
}
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));

const profileOf = (isManagedByStore: boolean | undefined) =>
	({ isManagedByStore }) as unknown as GetRestaurantProfileResponse;
const RESTAURANT = "00000000-0000-4000-8000-000000000020";
const STORE = {
	key: RESTAURANT,
	timeZone: "Asia/Tokyo",
	pausedUntilMs: null,
	minParty: 1,
	maxParty: 8,
	firstDate: "2026-12-25",
	lastDate: "2027-01-25",
	next: null,
};
/** API ごとの返事。予約とクーポンのほかは、どれも «まだ何も載せていない店» */
const answer = (state: string) => (endpoint: string) => {
	if (endpoint.endsWith("/booking")) return Promise.resolve(state === "off" ? { state } : { ...STORE, state });
	if (endpoint.endsWith("/menus")) return Promise.resolve({ menus: [], updatedMs: null });
	if (endpoint.endsWith("/coupons")) return Promise.resolve({ items: [{ id: "c1" }] });
	if (endpoint.endsWith("/photos")) return Promise.resolve({ cover: null, photos: [] });
	return Promise.resolve([]);
};

beforeAll(() => {
	(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

describe("店のページの追加区画", () => {
	beforeEach(() => jest.clearAllMocks());

	it.each([undefined, false])("店が使っていない店（%s）では、1 つも問い合わせず、何も差し込まない", (isManaged) => {
		const { result } = renderHook(() => useStoreSlots(RESTAURANT, profileOf(isManaged)));
		expect(mockCallBackend).not.toHaveBeenCalled();
		expect(result.current).toEqual({ slots: {}, isSettled: true });
	});

	it("店の情報を読んでいる間も、待たせない（読み終わるまで主ボタンを決めないのは店の情報の側）", () => {
		expect(renderHook(() => useStoreSlots(RESTAURANT, null)).result.current.isSettled).toBe(true);
		expect(mockCallBackend).not.toHaveBeenCalled();
	});

	it("予約を受けている店では、主ボタンが予約になり、押すと予約へ進む", async () => {
		mockCallBackend.mockImplementation(answer("open"));
		const { result } = renderHook(() => useStoreSlots(RESTAURANT, profileOf(true)));
		expect(result.current.isSettled).toBe(false);
		await settle();
		expect(result.current.isSettled).toBe(true);
		expect(result.current.slots.coupons).toBeTruthy();
		act(() => result.current.slots.reservation?.onPress());
		expect(mockPush).toHaveBeenCalledWith(
			expect.objectContaining({ pathname: "/[locale]/restaurant/[restaurantId]/reserve" }),
		);
	});

	it("画面下の «予約する» から進むときも、選んでいる日と人数で始める", async () => {
		mockCallBackend.mockImplementation(answer("open"));
		const { result } = renderHook(() => useStoreSlots(RESTAURANT, profileOf(true)));
		await settle();
		const availability = result.current.slots.availability as React.ReactElement<{
			onPick: (choice: { date: string; partySize: number }) => void;
		}>;
		availability.props.onPick({ date: "2027-01-02", partySize: 4 });
		act(() => result.current.slots.reservation?.onPress());
		expect(mockPush.mock.calls[0][0].params).toMatchObject({ date: "2027-01-02", party: "4" });
		// 時刻はまだ選んでいないので、席を押さえない
		expect(mockPush.mock.calls[0][0].params.pick).toBeUndefined();
	});

	it("どの投稿を見て来たかを、予約へ引き継ぐ", async () => {
		mockCallBackend.mockImplementation(answer("open"));
		const post = "00000000-0000-4000-8000-0000000000aa";
		const { result } = renderHook(() => useStoreSlots(RESTAURANT, profileOf(true), post));
		await settle();
		act(() => result.current.slots.reservation?.onPress());
		expect(mockPush).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ post }) }));
	});

	it.each(["off", "paused"])(
		"予約を受けていない・止めている店（%s）では、予約のボタンも、予約で使うクーポンも出さない",
		async (state) => {
			mockCallBackend.mockImplementation(answer(state));
			const { result } = renderHook(() => useStoreSlots(RESTAURANT, profileOf(true)));
			await settle();
			expect(result.current.isSettled).toBe(true);
			expect(result.current.slots.reservation).toBeFalsy();
			expect(result.current.slots.coupons).toBeFalsy();
		},
	);

	it("予約の API が落ちていても、店のページはこれまでどおり使える", async () => {
		mockCallBackend.mockRejectedValue(new Error("down"));
		const { result } = renderHook(() => useStoreSlots(RESTAURANT, profileOf(true)));
		await settle();
		expect(result.current.isSettled).toBe(true);
		expect(result.current.slots.reservation).toBeFalsy();
		expect(result.current.slots.photos).toEqual([]);
	});
});
