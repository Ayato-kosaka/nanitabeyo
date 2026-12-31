import React, { act } from "react";
import TestRenderer from "react-test-renderer";
import i18n from "@/lib/i18n";
import { useStoreSupport } from "./useStoreSupport";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const initialLocale = i18n.locale;
beforeAll(() => {
	i18n.locale = "ja-JP";
});
afterAll(() => {
	i18n.locale = initialLocale;
});

let mockFlags = { v1_rewards_enabled: "true", v1_support_app_guide_enabled: "true" } as Record<string, string>;
jest.mock("@/lib/remoteConfig", () => ({
	getRemoteConfig: () => mockFlags,
	subscribeRemoteConfig: () => () => undefined,
}));
const mockCallBackend = jest.fn();
jest.mock("@/hooks/useAPICall", () => ({ useAPICall: () => ({ callBackend: mockCallBackend }) }));
let mockUser: unknown = { id: "me", is_anonymous: false };
jest.mock("@/contexts/AuthProvider", () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock("@/contexts/SnackbarProvider", () => ({ useSnackbar: () => ({ showSnackbar: mockShowSnackbar }) }));
const mockShowSnackbar = jest.fn();
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));
jest.mock("@/hooks/useHaptics", () => ({
	useHaptics: () => ({ lightImpact: jest.fn(), selectionChanged: jest.fn() }),
}));
jest.mock("expo-router", () => ({ router: { push: (...args: unknown[]) => mockPush(...args) } }));
const mockPush = jest.fn();
jest.mock("expo-clipboard", () => ({ setStringAsync: (text: string) => mockCopy(text) }));
const mockCopy = jest.fn((_text: string) => Promise.resolve(true));
jest.mock("@/constants/Env", () => ({ Env: { WEB_BASE_URL: "https://example.test" } }));
jest.mock("expo-sharing", () => ({}));
let mockEntryOs = "ios";
jest.mock("@/features/support/lib/entry", () => {
	const actual = jest.requireActual("@/features/support/lib/entry");
	return { supportEntryOf: (_os: string, isGuideShown: boolean) => actual.supportEntryOf(mockEntryOs, isGuideShown) };
});

const reward = { totalMinor: 1234, currency: "JPY", endsMs: Date.now() + 11.5 * 86_400_000, periodDays: 14 };

type StoreProps = { id?: string; name?: string; isGuideRequested?: boolean };
function Store({ id = "store-1", name, isGuideRequested }: StoreProps) {
	const { slots, sheet } = useStoreSupport(id, name, { isGuideRequested });
	return (
		<>
			{slots.reward}
			{slots.support}
			{sheet}
		</>
	);
}
let tree: TestRenderer.ReactTestRenderer;
async function open(response: () => Promise<unknown>, props: StoreProps = { name: "見本酒場" }) {
	mockCallBackend.mockImplementation(response);
	await act(async () => {
		tree = TestRenderer.create(<Store {...props} />);
	});
}
const has = (testID: string) => tree.root.findAllByProps({ testID }).length > 0;
const press = (testID: string) =>
	act(async () =>
		tree.root.findAll((node) => node.props.testID === testID && !!node.props.onPress)[0]!.props.onPress(),
	);
const texts = () =>
	tree.root
		.findAll((node) => (node.type as unknown) === "Text")
		.map((node) => node.props.children)
		.flat(3)
		.filter((child) => typeof child === "string")
		.join("|");

beforeEach(() => {
	mockFlags = { v1_rewards_enabled: "true", v1_support_app_guide_enabled: "true" };
	mockUser = { id: "me", is_anonymous: false };
	mockEntryOs = "ios";
	[mockCallBackend, mockPush, mockCopy, mockShowSnackbar].forEach((mock) => mock.mockClear());
});
afterEach(() => act(async () => tree.unmount()));

describe("店舗詳細の表示", () => {
	it("報酬のある店舗は、店舗名の下の 1 行だけを出す", async () => {
		await open(async () => ({ reward }));
		expect(has("restaurant-reward-line")).toBe(true);
		expect(has("restaurant-support-row")).toBe(false);
		expect(texts()).toContain("報酬の合計 1,234円・残り12日");
	});

	it("報酬の無い店舗は、末尾の行だけを出す", async () => {
		await open(async () => ({ reward: null }));
		expect(has("restaurant-reward-line")).toBe(false);
		expect(has("restaurant-support-row")).toBe(true);
	});

	it.each([
		["API が未対応", () => Promise.reject({ status: 404 })],
		["通信できない", () => Promise.reject({ code: "network_error" })],
	])("%s ときは、何も出さない", async (_name, response) => {
		await open(response);
		expect(has("restaurant-reward-line")).toBe(false);
		expect(has("restaurant-support-row")).toBe(false);
	});

	it("公開していない間は、問い合わせも表示もしない", async () => {
		mockFlags = { v1_rewards_enabled: "false" };
		await open(async () => ({ reward }));
		expect(mockCallBackend).not.toHaveBeenCalled();
		expect(tree.toJSON()).toBeNull();
	});
});

describe("報酬の仕組みのシート", () => {
	it("1 件で全額を受け取れると読まれない書き方にする", async () => {
		await open(async () => ({ reward }));
		await press("restaurant-reward-line");
		expect(has("support-reward-sheet")).toBe(true);
		expect(texts()).toContain("合計 1,234円を投稿した人で分配・残り12日");
		expect(texts()).toContain("応援の開始から14日間");
	});

	it("食べたを記録は、ログインしていれば記録の画面へ進む", async () => {
		await open(async () => ({ reward }));
		await press("restaurant-reward-line");
		await press("support-record-button");
		expect(mockPush).toHaveBeenCalledWith(
			expect.objectContaining({ pathname: "/[locale]/restaurant/[restaurantId]/review" }),
		);
		expect(has("support-reward-sheet")).toBe(false);
	});

	it("ログインしていなければ、既存のログイン画面へ進む", async () => {
		mockUser = null;
		await open(async () => ({ reward }));
		await press("restaurant-reward-line");
		await press("support-record-button");
		expect(mockPush).toHaveBeenCalledWith({
			pathname: "/[locale]/auth/login",
			params: { locale: "ja-JP", next: "/ja-JP/restaurant/store-1/review" },
		});
	});
});

describe("この店舗を応援する", () => {
	it("ブラウザ版は、応援額の入力へ進む", async () => {
		mockEntryOs = "web";
		await open(async () => ({ reward }));
		await press("restaurant-reward-line");
		await press("support-store-button");
		expect(mockPush).toHaveBeenCalledWith({
			pathname: "/[locale]/support/[restaurantId]",
			params: { locale: "ja-JP", restaurantId: "store-1" },
		});
	});

	it("アプリは、案内を出してリンクをコピーする。画面は移らない", async () => {
		await open(async () => ({ reward: null }));
		await press("restaurant-support-row");
		expect(has("support-guide-sheet")).toBe(true);
		expect(texts()).toContain("見本酒場を応援する");
		expect(texts()).toContain("https://example.test/ja-JP/support/store-1");
		// 長押しで選ぶとブラウザを開ける端末があるため、選択できる文字にしない
		const [url] = tree.root.findAll((node) => node.props.testID === "support-guide-url");
		expect(url!.props.selectable).toBeFalsy();
		expect(url!.props.onPress).toBeUndefined();
		await press("support-copy-button");
		expect(mockCopy).toHaveBeenCalledWith("https://example.test/ja-JP/support/store-1");
		expect(mockShowSnackbar).toHaveBeenCalledWith("リンクをコピーしました\nブラウザで開いてください", {
			isAboveBottomAction: true,
		});
		expect(mockPush).not.toHaveBeenCalled();
	});

	it("アプリで応援のリンクを開くと、店舗の情報がそろったときに案内を 1 回だけ開く", async () => {
		await open(async () => ({ reward: null }), { isGuideRequested: true });
		expect(has("support-guide-sheet")).toBe(false);
		await act(async () => tree.update(<Store name="見本酒場" isGuideRequested />));
		expect(has("support-guide-sheet")).toBe(true);
		expect(texts()).toContain("https://example.test/ja-JP/support/store-1");
		await press("support-sheet-close");
		expect(has("support-guide-sheet")).toBe(false);
		await act(async () => tree.update(<Store name="見本酒場 駅前店" isGuideRequested />));
		expect(has("support-guide-sheet")).toBe(false);
	});

	it.each([
		["ブラウザ版", () => (mockEntryOs = "web")],
		["案内を消す設定", () => (mockFlags.v1_support_app_guide_enabled = "false")],
		["公開していない間", () => (mockFlags.v1_rewards_enabled = "false")],
	])("%sでは、応援のリンクから開いても案内を出さない", async (_name, prepare) => {
		prepare();
		await open(async () => ({ reward: null }), { name: "見本酒場", isGuideRequested: true });
		expect(has("support-guide-sheet")).toBe(false);
		expect(mockPush).not.toHaveBeenCalled();
	});

	it("案内を消す設定では、アプリに応援の操作を出さない", async () => {
		mockFlags.v1_support_app_guide_enabled = "false";
		await open(async () => ({ reward: null }));
		expect(has("restaurant-support-row")).toBe(false);
		await act(async () => tree.unmount());
		await open(async () => ({ reward }));
		await press("restaurant-reward-line");
		expect(has("support-record-button")).toBe(true);
		expect(has("support-store-button")).toBe(false);
	});
});
