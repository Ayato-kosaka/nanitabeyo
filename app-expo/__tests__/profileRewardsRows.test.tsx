/*
#2334 マイページの行の順番と、右端・下に添える状態を固定する。

- 予約履歴 → 記録と設定した料理カテゴリ → 店舗を応援する・投稿の報酬 → 設定の順
- «店舗を応援する» «投稿の報酬» は、公開していない間は出さない
- 状態を取得できない・応援も報酬も無いときは、行だけを出す（0 を出さない）
*/
import type { RewardSummary } from "@shared/contracts/rewards";
import React, { act } from "react";
import TestRenderer, { type ReactTestInstance } from "react-test-renderer";
import i18n from "@/lib/i18n";
import ProfileScreen from "../app/[locale]/(tabs)/profile/index";
import { useBookingsStore } from "@/features/booking/stores/useBookingsStore";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockPush = jest.fn();
jest.mock("expo-router", () => {
	const stub = { push: (href: unknown) => mockPush(href), replace: () => {}, back: () => {}, canGoBack: () => true };
	return { router: stub, useRouter: () => stub, useLocalSearchParams: () => ({}), useGlobalSearchParams: () => ({}) };
});
jest.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));
let mockUser = { id: "user-1", is_anonymous: false };
jest.mock("@/contexts/AuthProvider", () => ({
	useAuth: () => ({ user: mockUser, isAuthResolved: true, logout: jest.fn() }),
}));
let mockFlag = "true";
jest.mock("@/lib/remoteConfig", () => ({
	getRemoteConfig: () => ({ v1_rewards_enabled: mockFlag }),
	subscribeRemoteConfig: () => () => {},
}));
const mockCallBackend = jest.fn();
jest.mock("@/hooks/useAPICall", () => {
	const api = { callBackend: (...input: unknown[]) => mockCallBackend(...input) };
	return { useAPICall: () => api };
});
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP", isJapanese: true }) }));
jest.mock("@/hooks/useHaptics", () => ({ useHaptics: () => ({ lightImpact: jest.fn(), mediumImpact: jest.fn() }) }));
jest.mock("@/hooks/useLogger", () => ({ useLogger: () => ({ logFrontendEvent: jest.fn() }) }));
jest.mock("@/hooks/useScreenTrace", () => ({ useScreenTrace: () => {} }));
jest.mock("@/contexts/DialogProvider", () => ({ useDialog: () => ({ showDialog: jest.fn(), confirm: jest.fn() }) }));
jest.mock("@/contexts/SnackbarProvider", () => ({ useSnackbar: () => ({ showSnackbar: jest.fn() }) }));
jest.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
	SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("expo-image", () => ({ Image: "Image" }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("lottie-react-native", () => "LottieView");
jest.mock("expo-linear-gradient", () => ({
	LinearGradient: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("lucide-react-native", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/features/profile/hooks/useEnsureOwnProfileLoaded", () => ({ useEnsureOwnProfileLoaded: () => ({}) }));
jest.mock("@/features/profile/stores/useProfileStore", () => ({
	useProfileStore: (selector: (state: { profile: unknown }) => unknown) =>
		selector({ profile: { id: "user-1", display_name: "見本", bio: "自己紹介" } }),
}));

const HOUR = 3_600_000;
const booking = (id: string, hours: number, status = "confirmed") => ({
	id,
	status,
	storeName: `店舗${id}`,
	startMs: Date.parse("2027-01-08T10:00:00Z") + hours * HOUR,
	timeZone: "Asia/Tokyo",
});
const summary = (extra: Partial<RewardSummary> = {}): RewardSummary => ({
	currency: "JPY",
	supportingStoreCount: 3,
	confirmedMinor: 1234,
	runningPostCount: 5,
	...extra,
});

let tree: TestRenderer.ReactTestRenderer | null = null;
const render = async (answer: RewardSummary | null, bookings: ReturnType<typeof booking>[] = []) => {
	mockCallBackend.mockImplementation((path: string) =>
		answer && path === "v1/users/me/post-rewards/summary" ? Promise.resolve(answer) : Promise.reject({ status: 404 }),
	);
	useBookingsStore.setState({ userId: mockUser.id, items: bookings as never, waits: [], restore: async () => {} });
	await act(async () => {
		tree = TestRenderer.create(<ProfileScreen />);
	});
	return tree!.root;
};
const row = (root: ReactTestInstance, testID: string) =>
	root.findAll((node) => node.props.testID === testID && !!node.props.accessibilityLabel)[0];
const labelOf = (root: ReactTestInstance, testID: string) => row(root, testID)?.props.accessibilityLabel;

beforeEach(() => {
	i18n.locale = "ja-JP";
	jest.useFakeTimers({ doNotFake: ["queueMicrotask", "setImmediate", "nextTick"] });
	jest.setSystemTime(Date.parse("2027-01-08T03:00:00Z"));
	mockUser = { id: "user-1", is_anonymous: false };
	mockFlag = "true";
	mockPush.mockClear();
	mockCallBackend.mockReset();
});
afterEach(async () => {
	await act(async () => tree?.unmount());
	tree = null;
	jest.useRealTimers();
});

it("行を、決められた順に出す", async () => {
	const root = await render(summary(), [booking("A", 1)]);
	const ids = root
		.findAll((node) => /^(profile|settings)-/.test(node.props.testID ?? "") && !!node.props.label)
		.map((node) => node.props.testID);
	expect(ids).toEqual([
		"profile-bookings",
		"profile-liked",
		"profile-saved-dish-categories",
		"settings-my-group-votes",
		"settings-blocked-dish-categories",
		"profile-support",
		"profile-rewards",
		"settings-about",
		"settings-device-settings",
		"settings-notifications",
		"settings-content-reports",
		"settings-account",
	]);
});

it("公開していない間は 2 行を出さず、問い合わせもしない", async () => {
	mockFlag = "false";
	const root = await render(summary());
	expect(row(root, "profile-support")).toBeUndefined();
	expect(row(root, "profile-rewards")).toBeUndefined();
	expect(mockCallBackend.mock.calls.filter(([path]) => /reward/.test(path))).toEqual([]);
	expect(row(root, "settings-about")).toBeDefined();
});

it.each([
	["確定した報酬がある", summary(), "店舗を応援する 応援中 3店舗", "投稿の報酬 確定 1,234円"],
	["集計中だけ", summary({ confirmedMinor: 0 }), "店舗を応援する 応援中 3店舗", "投稿の報酬 集計中 5件"],
	[
		"応援も報酬も無い",
		summary({ supportingStoreCount: 0, confirmedMinor: 0, runningPostCount: 0 }),
		"店舗を応援する",
		"投稿の報酬",
	],
	["取得できない", null, "店舗を応援する", "投稿の報酬"],
])("状態を添える: %s", async (_name, answer, support, reward) => {
	const root = await render(answer);
	expect(labelOf(root, "profile-support")).toBe(support);
	expect(labelOf(root, "profile-rewards")).toBe(reward);
});

it("ログインしていない人には、状態を問い合わせずに行を出す", async () => {
	mockUser = { id: "guest", is_anonymous: true };
	const root = await render(summary());
	expect(labelOf(root, "profile-rewards")).toBe("投稿の報酬");
	expect(mockCallBackend.mock.calls.filter(([path]) => /reward/.test(path))).toEqual([]);
});

it("選択すると、それぞれの画面へ移る", async () => {
	const root = await render(summary());
	await act(async () => row(root, "profile-support")!.props.onPress());
	await act(async () => row(root, "profile-rewards")!.props.onPress());
	expect(mockPush.mock.calls).toEqual([
		[{ pathname: "/[locale]/support", params: { locale: "ja-JP" } }],
		[{ pathname: "/[locale]/rewards", params: { locale: "ja-JP" } }],
	]);
});

describe("予約履歴", () => {
	it("最も早い次の予約の日時と店名を添える。終わった予約とキャンセルは数えない", async () => {
		const root = await render(null, [
			booking("C", 48),
			booking("B", 24),
			booking("終了", -72),
			booking("取消", 1, "cancelled"),
		]);
		expect(labelOf(root, "profile-bookings")).toBe("予約履歴 1月9日(土) 19:00\u3000店舗B");
	});

	it("次の予約が無いときは行だけ、予約が 1 件も無い人には行も出さない", async () => {
		expect(labelOf(await render(null, [booking("終了", -72)]), "profile-bookings")).toBe("予約履歴");
		await act(async () => tree?.unmount());
		expect(row(await render(null), "profile-bookings")).toBeUndefined();
	});
});

it("プロフィールは、名前と編集を 1 行で出す", async () => {
	const root = await render(null);
	expect(labelOf(root, "profile-edit-button")).toBe("見本 プロフィールを編集");
	await act(async () => row(root, "profile-edit-button")!.props.onPress());
	expect(mockPush).toHaveBeenCalledWith({
		pathname: "/[locale]/(tabs)/profile/edit",
		params: { locale: "ja-JP" },
	});
});
