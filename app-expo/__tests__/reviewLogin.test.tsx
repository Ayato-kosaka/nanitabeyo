/*
#2280 記録の画面を、ログインしていない人が URL・通知・予約の詳細から直接開いたときの動きを固定する。

記録の投稿はログインが必要なため、開いた時点でログイン画面へ移す。フォームを先に描くと、入力の後の投稿で失敗する。
端末では、フォームを描いた時点で写真の選択も始まる。
*/
import React, { act } from "react";
import TestRenderer from "react-test-renderer";
import ReviewScreen from "../app/[locale]/restaurant/[restaurantId]/review";
import ReviewFromMediaScreen from "../app/[locale]/restaurant/[restaurantId]/review-from-media/[dishMediaId]";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
let mockCanDismiss = true;
let mockPath = "";
let mockIsFocused = true;
jest.mock("expo-router", () => {
	const stub = {
		push: (href: unknown) => mockPush(href),
		replace: (href: unknown) => mockReplace(href),
		back: () => mockBack(),
		canGoBack: () => mockCanDismiss,
		canDismiss: () => mockCanDismiss,
	};
	return {
		router: stub,
		useRouter: () => stub,
		usePathname: () => mockPath,
		useLocalSearchParams: () => ({ restaurantId: "store-1", dishMediaId: "post-1" }),
		useGlobalSearchParams: () => ({}),
	};
});
jest.mock("@react-navigation/native", () => ({ useIsFocused: () => mockIsFocused }));
let mockAuth: { user: { id: string; is_anonymous: boolean } | null; isAuthResolved: boolean };
jest.mock("@/contexts/AuthProvider", () => ({ useAuth: () => mockAuth }));
const mockCallBackend = jest.fn();
jest.mock("@/hooks/useAPICall", () => {
	const api = { callBackend: (...input: unknown[]) => mockCallBackend(...input) };
	return { useAPICall: () => api };
});
jest.mock("@/hooks/useLogger", () => {
	const logger = { logFrontendEvent: jest.fn() };
	return { useLogger: () => logger };
});
jest.mock("@/contexts/SnackbarProvider", () => {
	const snackbar = { showSnackbar: jest.fn() };
	return { useSnackbar: () => snackbar };
});
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));
jest.mock("@/hooks/useHaptics", () => {
	const haptics = { lightImpact: jest.fn(), mediumImpact: jest.fn() };
	return { useHaptics: () => haptics };
});
jest.mock("@/hooks/useAndroidHardwareBack", () => ({ useAndroidHardwareBack: jest.fn() }));
jest.mock("@/components/ScreenHeader", () => ({ ScreenHeader: "ScreenHeader" }));
jest.mock("@/components/LoadingIndicator", () => ({ LoadingIndicator: "LoadingIndicator" }));
jest.mock("@/features/map/components/ReviewForm", () => ({ ReviewForm: "ReviewForm" }));

const member = { user: { id: "me", is_anonymous: false }, isAuthResolved: true };
const guest = { user: { id: "guest", is_anonymous: true }, isAuthResolved: true };
const store = { restaurant: { id: "store-1", name: "店舗" } };
const media = { dish_media: { id: "post-1" }, dish: { id: "dish-1" }, dish_reviews: [], restaurant: store.restaurant };

let tree: TestRenderer.ReactTestRenderer;
const has = (name: string) => tree.root.findAll((node) => node.type === (name as never)).length > 0;

beforeEach(() => {
	[mockPush, mockReplace, mockBack, mockCallBackend].forEach((mock) => mock.mockReset());
	mockCallBackend.mockImplementation(async (path: string) =>
		path.includes("dish-media") ? { items: [media] } : store,
	);
	mockCanDismiss = true;
	mockIsFocused = true;
	mockAuth = guest;
});
afterEach(() => act(async () => tree.unmount()));

describe.each([
	["店舗の記録", ReviewScreen, "/ja-JP/restaurant/store-1/review"],
	["投稿からの記録", ReviewFromMediaScreen, "/ja-JP/restaurant/store-1/review-from-media/post-1"],
])("%sの画面", (_name, Screen, path) => {
	const draw = () =>
		act(async () => {
			tree = TestRenderer.create(<Screen key="screen" />);
		});
	/** ログイン画面へ移り、戻ってきた */
	const comeBack = async (auth: typeof mockAuth) => {
		mockIsFocused = false;
		await act(async () => tree.update(<Screen key="screen" />));
		mockAuth = auth;
		mockIsFocused = true;
		await act(async () => tree.update(<Screen key="screen" />));
	};
	beforeEach(() => {
		mockPath = path;
	});

	it("ログインしていれば、そのまま記録できる", async () => {
		mockAuth = member;
		await draw();
		expect(has("ReviewForm")).toBe(true);
		expect(mockPush).not.toHaveBeenCalled();
	});

	it("ログインしていなければ、フォームを描かずにログイン画面へ移り、終わるとこの画面へ戻る", async () => {
		await draw();
		expect(mockPush.mock.calls).toEqual([
			[{ pathname: "/[locale]/auth/login", params: { locale: "ja-JP", next: path } }],
		]);
		expect(has("ReviewForm")).toBe(false);
		await comeBack(member);
		expect(has("ReviewForm")).toBe(true);
		expect(mockPush).toHaveBeenCalledTimes(1);
		expect(mockBack).not.toHaveBeenCalled();
	});

	it.each([
		["前の画面があれば、1 つ前へ戻る", true],
		["直接開いたときは、店舗詳細へ移る", false],
	])("ログインせずに戻り、%s", async (_case, canDismiss) => {
		mockCanDismiss = canDismiss;
		await draw();
		await comeBack(guest);
		expect(mockPush).toHaveBeenCalledTimes(1);
		expect(mockBack).toHaveBeenCalledTimes(canDismiss ? 1 : 0);
		expect(mockReplace.mock.calls).toEqual(
			canDismiss
				? []
				: [[{ pathname: "/[locale]/restaurant/[restaurantId]", params: { locale: "ja-JP", restaurantId: "store-1" } }]],
		);
	});

	it("ログインの確認が終わるまでは、移らずに待つ", async () => {
		mockAuth = { user: null, isAuthResolved: false };
		await draw();
		expect(mockPush).not.toHaveBeenCalled();
		expect(has("ReviewForm")).toBe(false);
	});
});
