import React, { act } from "react";
import TestRenderer from "react-test-renderer";
import { useRewardsGate } from "./useRewardsGate";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockFlag = "true";
let mockIsSettled = true;
jest.mock("@/lib/remoteConfig", () => ({
	getRemoteConfig: () => ({ v1_rewards_enabled: mockFlag }),
	isRemoteConfigSettled: () => mockIsSettled,
	subscribeRemoteConfig: () => () => undefined,
}));
let mockAuth: unknown;
jest.mock("@/contexts/AuthProvider", () => ({ useAuth: () => mockAuth }));
jest.mock("@/hooks/useAPICall", () => ({ useAPICall: () => ({ callBackend: jest.fn() }) }));
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));
let mockIsFocused = true;
jest.mock("@react-navigation/native", () => ({ useIsFocused: () => mockIsFocused }));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
	router: { push: (...args: unknown[]) => mockPush(...args) },
	usePathname: () => "/ja-JP/support/store-1",
}));

const member = { user: { id: "me", is_anonymous: false }, isAuthResolved: true };
const guest = { user: { id: "guest", is_anonymous: true }, isAuthResolved: true };
const leave = jest.fn();
let userId: string | null;
let tree: TestRenderer.ReactTestRenderer;
function Probe({ round: _round }: { round: number }) {
	userId = useRewardsGate(leave);
	return null;
}
let round = 0;
const draw = () =>
	act(async () => {
		if (round++ === 0) tree = TestRenderer.create(<Probe round={round} />);
		else tree.update(<Probe round={round} />);
	});

beforeEach(() => {
	[mockPush, leave].forEach((mock) => mock.mockClear());
	mockFlag = "true";
	mockIsSettled = true;
	mockIsFocused = true;
	round = 0;
});
afterEach(() => act(async () => tree.unmount()));

it("ログインしていれば、そのまま開く", async () => {
	mockAuth = member;
	await draw();
	expect(userId).toBe("me");
	expect(mockPush).not.toHaveBeenCalled();
});

it("ログインしていなければログイン画面へ移り、終わるとこの画面を開く", async () => {
	mockAuth = guest;
	await draw();
	expect(userId).toBeNull();
	expect(mockPush).toHaveBeenCalledWith({
		pathname: "/[locale]/auth/login",
		params: { locale: "ja-JP", next: "/ja-JP/support/store-1" },
	});
	mockIsFocused = false;
	await draw();
	mockAuth = member;
	mockIsFocused = true;
	await draw();
	expect(userId).toBe("me");
	expect(leave).not.toHaveBeenCalled();
});

it("ログインせずに戻った場合は、もう一度ログイン画面を開かず、1 つ前へ戻る", async () => {
	mockAuth = guest;
	await draw();
	mockIsFocused = false;
	await draw();
	mockIsFocused = true;
	await draw();
	expect(mockPush).toHaveBeenCalledTimes(1);
	expect(leave).toHaveBeenCalledTimes(1);
});

it("ブラウザの戻るで画面が作り直されても、1 つ前へ戻る。次に開いたときは、もう一度ログインを求める", async () => {
	mockAuth = guest;
	await draw();
	expect(mockPush).toHaveBeenCalledTimes(1);
	const reopen = async () => {
		await act(async () => tree.unmount());
		round = 0;
		await draw();
	};
	await reopen();
	expect(mockPush).toHaveBeenCalledTimes(1);
	expect(leave).toHaveBeenCalledTimes(1);
	await reopen();
	expect(mockPush).toHaveBeenCalledTimes(2);
	expect(leave).toHaveBeenCalledTimes(1);
});

it("認証の確認が終わるまでは、移らずに待つ", async () => {
	mockAuth = { user: null, isAuthResolved: false };
	await draw();
	expect(userId).toBeNull();
	expect(mockPush).not.toHaveBeenCalled();
	expect(leave).not.toHaveBeenCalled();
});

it("公開していないときは 1 つ前へ戻る。設定が決まるまでは待つ", async () => {
	mockAuth = member;
	mockFlag = "false";
	mockIsSettled = false;
	await draw();
	expect(userId).toBeNull();
	expect(leave).not.toHaveBeenCalled();
	mockIsSettled = true;
	await draw();
	expect(leave).toHaveBeenCalledTimes(1);
});
