/*
#2280 ログインの後に、履歴に残っている元の画面へ戻ることを、本物の expo-router の履歴で固定する。

端末の OAuth は «元の画面 → ログイン画面 → auth/callback（ログイン画面と置き換え）» と進む。元の画面は
履歴に残っているため、callback が行き先を新しく積むと、同じ画面が 2 枚重なる。記録の画面では、
それぞれのフォームが写真の選択を始めるため、選択が 2 回起動する。
*/
import { ExpoRoot, router, Stack, Tabs, usePathname } from "expo-router";
import React, { act, useEffect } from "react";
import { Linking } from "react-native";
import TestRenderer from "react-test-renderer";
import AuthCallbackScreen from "../app/[locale]/auth/callback";
import LoginScreen from "../app/[locale]/auth/login";
import ReviewScreen from "../app/[locale]/restaurant/[restaurantId]/review";
import ReviewFromMediaScreen from "../app/[locale]/restaurant/[restaurantId]/review-from-media/[dishMediaId]";
import { useLoginGate } from "@/hooks/useLoginGate";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
process.env.EXPO_ROUTER_IMPORT_MODE = "sync";

type User = { id: string; is_anonymous: boolean };
const mockGuest: User = { id: "guest", is_anonymous: true };
const mockMember: User = { id: "me", is_anonymous: false };
const mockAuth = {
	user: mockGuest,
	listeners: new Set<() => void>(),
	signIn() {
		mockAuth.user = mockMember;
		mockAuth.listeners.forEach((listener) => listener());
	},
};
let mockIsSignInCancelled = false;
let mockSignInDelay: Promise<void> = Promise.resolve();
jest.mock("@/contexts/AuthProvider", () => ({
	useAuth: () => ({
		user: jest.requireActual<typeof import("react")>("react").useSyncExternalStore(
			(listener: () => void) => {
				mockAuth.listeners.add(listener);
				return () => mockAuth.listeners.delete(listener);
			},
			() => mockAuth.user,
		),
		isAuthResolved: true,
		handleOAuthResultUrl: async () => {
			await mockSignInDelay;
			if (mockIsSignInCancelled) throw Object.assign(new Error("access_denied"), { error_code: "access_denied" });
			// 本物と同じく、結果を返す前に、ログイン済みの利用者が全画面へ届く
			mockAuth.signIn();
			return { status: "authenticated", user: mockMember, via: "pkce" };
		},
	}),
}));
const mockSelectMedia = jest.fn();
jest.mock("@/features/map/components/ReviewForm", () => ({
	// 本物は、描いた時点で写真の選択を始める（features/map/components/ReviewForm.test.tsx）
	ReviewForm: function MockReviewForm({ prefilledMedia }: { prefilledMedia?: unknown }) {
		jest.requireActual<typeof import("react")>("react").useEffect(() => {
			mockSelectMedia(prefilledMedia ? "投稿の写真" : "写真を選ぶ");
		}, []);
		return null;
	},
}));
jest.mock("@/hooks/useAPICall", () => {
	const store = { restaurant: { id: "store-1", name: "店舗" } };
	const media = {
		dish_media: { id: "post-1" },
		dish: { id: "dish-1" },
		dish_reviews: [],
		restaurant: store.restaurant,
	};
	const api = { callBackend: async (path: string) => (path.includes("dish-media") ? { items: [media] } : store) };
	return { useAPICall: () => api };
});
jest.mock("@/hooks/useLogger", () => {
	const logger = { logFrontendEvent: jest.fn() };
	return { useLogger: () => logger };
});
jest.mock("@/hooks/useHaptics", () => {
	const haptics = { lightImpact: jest.fn(), mediumImpact: jest.fn() };
	return { useHaptics: () => haptics };
});
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));
jest.mock("@/contexts/SnackbarProvider", () => ({ useSnackbar: () => ({ showSnackbar: jest.fn() }) }));
jest.mock("@/contexts/DialogProvider", () => ({ useDialog: () => ({ confirm: jest.fn() }) }));
jest.mock("@/features/profile/hooks/useProfile", () => ({ useProfile: () => ({ createUserProfile: jest.fn() }) }));
jest.mock("@/hooks/useAndroidHardwareBack", () => ({ useAndroidHardwareBack: jest.fn() }));
jest.mock("@/components/ScreenHeader", () => ({ ScreenHeader: "ScreenHeader" }));
jest.mock("@/components/LoadingIndicator", () => ({ LoadingIndicator: "LoadingIndicator" }));
jest.mock("@/features/auth/components/LoginForm", () => ({ LoginForm: "LoginForm" }));

let path = "";
/** 残っている画面の枚数。画面の名前ごとに数える */
const mounted: Record<string, number> = {};
/** 作られた累計の回数。置き換えで作り直されると増える（枚数は 1 のままで、入力だけが失われる） */
const created: Record<string, number> = {};
const screen = (name: string) =>
	function MockScreen() {
		useEffect(() => {
			mounted[name] = (mounted[name] ?? 0) + 1;
			created[name] = (created[name] ?? 0) + 1;
			return () => {
				mounted[name] -= 1;
			};
		}, []);
		return null;
	};
function Layout() {
	path = usePathname();
	return <Stack />;
}
/** 応援と報酬の画面と同じ仕組みの画面 */
const Support = screen("応援");
function SupportScreen() {
	return useLoginGate(() => router.back()) ? <Support /> : null;
}
const Login = screen("ログイン");
const routes: Record<string, React.ComponentType> = {
	"[locale]/_layout": Layout,
	"[locale]/(tabs)/_layout": () => <Tabs />,
	"[locale]/(tabs)/search/index": screen("検索"),
	"[locale]/(tabs)/profile/index": screen("マイページ"),
	"[locale]/(tabs)/my-dishes/index": screen("食べたい/食べた"),
	"[locale]/add-record": screen("追加"),
	"[locale]/restaurant/[restaurantId]": screen("店舗詳細"),
	"[locale]/restaurant/[restaurantId]/review": ReviewScreen,
	"[locale]/restaurant/[restaurantId]/review-from-media/[dishMediaId]": ReviewFromMediaScreen,
	"[locale]/support/[restaurantId]": SupportScreen,
	"[locale]/onboarding/index": screen("使い方"),
	"[locale]/onboarding/location": screen("位置情報"),
	"[locale]/auth/login": Login,
	"[locale]/auth/callback": AuthCallbackScreen,
};
const context = Object.assign((id: string) => ({ default: routes[id.slice(2, -4)] }), {
	keys: () => Object.keys(routes).map((name) => `./${name}.tsx`),
	resolve: (id: string) => id,
	id: "0",
});

let tree: TestRenderer.ReactTestRenderer;
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
const go = async (move: () => void) => {
	await act(async () => move());
	await settle();
};
const open = async (location: string) => {
	await act(async () => {
		tree = TestRenderer.create(<ExpoRoot context={context as never} location={location} />);
	});
	await settle();
};
/** 端末の OAuth から戻る。AuthProvider の openOAuthBrowserSession と同じく、ログイン画面を callback へ置き換える */
const finishLogin = (next: string) =>
	go(() =>
		router.replace({
			pathname: "/[locale]/auth/callback",
			params: { locale: "ja-JP", intent: "signin", next, code: "code" },
		} as never),
	);
/** 既存の画面から «ログイン» を押して、終わるまで */
const login = async (next: string, opener: () => void) => {
	await go(opener);
	await go(() => router.push({ pathname: "/[locale]/auth/login", params: { locale: "ja-JP", next } } as never));
	await finishLogin(next);
};
const count = (Screen: React.ComponentType) => tree.root.findAllByType(Screen).length;

beforeEach(() => {
	mockAuth.user = mockGuest;
	mockIsSignInCancelled = false;
	mockSignInDelay = Promise.resolve();
	mockSelectMedia.mockReset();
	for (const counts of [mounted, created]) Object.keys(counts).forEach((name) => delete counts[name]);
	routes["[locale]/auth/login"] = Login;
	jest.spyOn(Linking, "getInitialURL").mockResolvedValue(null);
});
afterEach(() => act(async () => tree.unmount()));

const STORE = "/ja-JP/restaurant/store-1";

describe.each([
	["店舗の記録", `${STORE}/review`, ReviewScreen, ["写真を選ぶ"]],
	["投稿からの記録", `${STORE}/review-from-media/post-1`, ReviewFromMediaScreen, ["投稿の写真"]],
])("%sの画面からログインする", (_name, target, Screen, selections) => {
	beforeEach(async () => {
		await open(STORE);
		await go(() => router.push(target as never));
		expect(path).toBe("/ja-JP/auth/login");
	});

	it("元の画面へ戻る。画面は 1 枚で、写真の選択は 1 回だけ始まる", async () => {
		await finishLogin(target);
		expect(path).toBe(target);
		expect(count(Screen)).toBe(1);
		expect(mockSelectMedia.mock.calls).toEqual(selections.map((selection) => [selection]));
		await go(() => router.back());
		expect(path).toBe(STORE);
	});

	it("ログインが成立しても、ログインの処理が終わって前面に戻るまでは、フォームを描かない", async () => {
		await go(() => mockAuth.signIn());
		expect(path).toBe("/ja-JP/auth/login");
		expect(mockSelectMedia).not.toHaveBeenCalled();
	});

	it("記録の途中で別の画面を開いても、フォームを作り直さない", async () => {
		await finishLogin(target);
		await go(() => router.push("/ja-JP/add-record" as never));
		await go(() => router.back());
		expect(path).toBe(target);
		expect(mockSelectMedia).toHaveBeenCalledTimes(1);
	});

	it("ログインを取り消すと、記録を開く前の画面へ戻る", async () => {
		mockIsSignInCancelled = true;
		await finishLogin(target);
		expect(path).toBe(STORE);
		expect(count(Screen)).toBe(0);
		expect(mockSelectMedia).not.toHaveBeenCalled();
	});

	it("ログインせずに別の画面へ移り、もう一度開いたときは、もう一度ログインを求める", async () => {
		await go(() => router.dismissTo(STORE as never));
		await go(() => router.push(target as never));
		expect(path).toBe("/ja-JP/auth/login");
		await finishLogin(target);
		expect(path).toBe(target);
		expect(count(Screen)).toBe(1);
	});
});

it("端末のリンクで callback がログイン画面の上に開いた場合も、元の画面へ戻る", async () => {
	await open(STORE);
	await go(() => router.push(`${STORE}/review` as never));
	await go(() =>
		router.push({
			pathname: "/[locale]/auth/callback",
			params: { locale: "ja-JP", intent: "signin", next: `${STORE}/review`, code: "code" },
		} as never),
	);
	expect(path).toBe(`${STORE}/review`);
	expect(count(ReviewScreen)).toBe(1);
	expect(mounted["ログイン"]).toBe(0);
	expect(mockSelectMedia).toHaveBeenCalledTimes(1);
});

/** 追加の画面からログインし、処理が終わる前に、戻る操作で追加の画面へ戻る。返り値で処理を終える */
const leaveWhileSigningIn = async (next: string) => {
	let finish = () => {};
	mockSignInDelay = new Promise((resolve) => (finish = resolve));
	await open(STORE);
	await login(next, () => router.push("/ja-JP/add-record" as never));
	await go(() => router.back());
	expect(path).toBe("/ja-JP/add-record");
	return () => go(() => finish());
};

it("ログインの処理を待つ間に元の画面へ戻っていれば、開き直さない", async () => {
	const finish = await leaveWhileSigningIn("/ja-JP/add-record");
	await finish();
	expect(path).toBe("/ja-JP/add-record");
	expect(created["追加"]).toBe(1);
	await go(() => router.back());
	expect(path).toBe(STORE);
});

it.each([
	["行き先が履歴にある", "/ja-JP/add-record"],
	["行き先が履歴に無い", "/ja-JP/restaurant/store-2"],
	["行き先が無い", ""],
])("ログインの処理を待つ間に別の画面へ移っていれば、その画面を置き換えない（%s）", async (_name, next) => {
	const finish = await leaveWhileSigningIn(next);
	await go(() => router.push("/ja-JP/onboarding" as never));
	await finish();
	expect(path).toBe("/ja-JP/onboarding");
	expect([created["使い方"], created["追加"]]).toEqual([1, 1]);
	await go(() => router.back());
	expect(path).toBe("/ja-JP/add-record");
});

it.each([
	["店舗の記録", `${STORE}/review`, ReviewScreen, 1],
	["応援", "/ja-JP/support/store-1", SupportScreen, 0],
])(
	"ログイン画面を開いている間にログインが成立した場合も、元の画面へ戻る（%s）",
	async (_name, target, Screen, picks) => {
		routes["[locale]/auth/login"] = LoginScreen;
		await open(STORE);
		await go(() => router.push(target as never));
		expect(path).toBe("/ja-JP/auth/login");
		await go(() => mockAuth.signIn());
		expect(path).toBe(target);
		expect(count(Screen)).toBe(1);
		expect(mockSelectMedia).toHaveBeenCalledTimes(picks);
		await go(() => router.back());
		expect(path).toBe(STORE);
	},
);

it.each([
	["応援・報酬の画面", "/ja-JP/support/store-1", "/ja-JP/support/store-1", "応援"],
	["マイページ", "/ja-JP/profile", "/ja-JP/profile", "マイページ"],
	["食べたい/食べた", "/ja-JP/my-dishes", "/ja-JP/my-dishes", "食べたい/食べた"],
	["食べたを記録のタブ", "/ja-JP/add-record", "/ja-JP/add-record", "追加"],
])("%sからログインすると、同じ画面が 1 枚だけ残る", async (_name, from, next, name) => {
	await open("/ja-JP/search");
	if (name === "応援") {
		await go(() => router.push(from as never));
		await finishLogin(next);
	} else {
		await login(next, () => router.push(from as never));
	}
	expect(path).toBe(next);
	expect(mounted[name]).toBe(1);
	expect(mounted["検索"]).toBe(1);
});

it.each([
	["店舗詳細の報酬の案内から記録へ進む", STORE, `${STORE}/review`, ReviewScreen],
	["使い方から位置情報の説明へ進む", "/ja-JP/onboarding", "/ja-JP/onboarding/location", null],
])("%s: 行き先が元の画面と違うときは、行き先を 1 枚だけ開く", async (_name, from, next, Screen) => {
	await open("/ja-JP/search");
	await login(next, () => router.push(from as never));
	expect(path).toBe(next);
	if (Screen) {
		expect(count(Screen)).toBe(1);
		expect(mockSelectMedia).toHaveBeenCalledTimes(1);
	} else {
		expect(mounted["位置情報"]).toBe(1);
	}
	await go(() => router.back());
	expect(path).toBe(from);
});

it("ブラウザのログインのように履歴が無いときは、行き先を開く", async () => {
	await open(`/ja-JP/auth/callback?intent=signin&code=code&next=${encodeURIComponent(`${STORE}/review`)}`);
	expect(path).toBe(`${STORE}/review`);
	expect(count(ReviewScreen)).toBe(1);
	expect(mockSelectMedia).toHaveBeenCalledTimes(1);
});
