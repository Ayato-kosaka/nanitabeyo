// #2403 マイページの「ブロックした利用者」。一覧・0 件・失敗・取り消しを固定する。
import React, { act } from "react";
import TestRenderer, { type ReactTestRenderer } from "react-test-renderer";

jest.mock("expo-router", () => ({ router: { back: jest.fn() } }));
jest.mock("@/components/ScreenHeader", () => ({ ScreenHeader: () => null }));
jest.mock("@/components/UserAvatar", () => ({ UserAvatar: () => null }));
jest.mock("@/components/LoadingIndicator", () => ({ LoadingIndicator: () => null }));
jest.mock("@/components/EmptyState", () => {
	const { View } = jest.requireActual("react-native");
	return { EmptyState: (props: object) => <View {...props} /> };
});
jest.mock("@/hooks/useHaptics", () => ({ useHaptics: () => ({ lightImpact: jest.fn() }) }));
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));
jest.mock("@/hooks/useLogger", () => ({ useLogger: () => ({ logFrontendEvent: jest.fn() }) }));
jest.mock("@/lib/i18n", () => ({ __esModule: true, default: { t: (key: string) => key } }));
const mockShowDialog = jest.fn();
jest.mock("@/contexts/DialogProvider", () => ({ useDialog: () => ({ showDialog: mockShowDialog }) }));
const mockShowSnackbar = jest.fn();
jest.mock("@/contexts/SnackbarProvider", () => ({ useSnackbar: () => ({ showSnackbar: mockShowSnackbar }) }));
const mockUnblock = jest.fn();
jest.mock("@/features/userBlocks/useBlockUser", () => ({ useBlockUser: () => ({ unblockUser: mockUnblock }) }));
const mockCallBackend = jest.fn();
jest.mock("@/hooks/useAPICall", () => ({ useAPICall: () => ({ callBackend: mockCallBackend }) }));

import BlockedUsersScreen from "@/app/[locale]/(tabs)/profile/blocked-users";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let tree: ReactTestRenderer;
const render = () =>
	act(async () => {
		tree = TestRenderer.create(<BlockedUsersScreen />);
	});
const find = (testID: string) => tree.root.findAll((node) => node.props?.testID === testID)[0];
const users = (...ids: string[]) => ids.map((id) => ({ id, display_name: id, avatarUrls: undefined }));

beforeEach(() => {
	jest.clearAllMocks();
	mockUnblock.mockResolvedValue(undefined);
	mockCallBackend.mockResolvedValue({ data: users("u1", "u2"), nextCursor: null });
});
afterEach(() => act(() => tree.unmount()));

it("ブロックした利用者を一覧にする", async () => {
	await render();
	expect(mockCallBackend).toHaveBeenCalledWith("v1/users/me/blocked-users", { method: "GET", requestPayload: {} });
	expect(find("blocked-user-u1")).toBeDefined();
	expect(find("blocked-user-u2")).toBeDefined();
});

it("0 件と、読み込みの失敗を区別して表示する", async () => {
	mockCallBackend.mockResolvedValue({ data: [], nextCursor: null });
	await render();
	expect(find("blocked-users-empty-state").props.error).toBeNull();
	act(() => tree.unmount());

	mockCallBackend.mockRejectedValueOnce(new Error("network"));
	await render();
	expect(find("blocked-users-empty-state").props.error).toBe("Settings.blockedUsers.loadFailed");
	mockCallBackend.mockResolvedValue({ data: users("u1"), nextCursor: null });
	await act(async () => find("blocked-users-empty-state").props.onRetry());
	expect(find("blocked-user-u1")).toBeDefined();
});

it("確認してから取り消し、その行だけを除く", async () => {
	await render();
	await act(async () => find("blocked-user-unblock-u1").props.onPress());
	expect(mockUnblock).not.toHaveBeenCalled();
	await act(async () => mockShowDialog.mock.calls[0][1].onConfirm());
	expect(mockUnblock).toHaveBeenCalledWith("u1");
	expect(find("blocked-user-u1")).toBeUndefined();
	expect(find("blocked-user-u2")).toBeDefined();
	expect(mockShowSnackbar).toHaveBeenCalledWith("Settings.blockedUsers.unblocked");
});

it("取り消しに失敗したら、行を残す", async () => {
	mockUnblock.mockRejectedValue(new Error("network"));
	await render();
	await act(async () => find("blocked-user-unblock-u1").props.onPress());
	await expect(mockShowDialog.mock.calls[0][1].onConfirm()).rejects.toThrow("network");
	expect(find("blocked-user-u1")).toBeDefined();
});
