// #2403 ブロックの確認・保存・取り消し。
import { act } from "react";
import TestRenderer from "react-test-renderer";

type DialogOptions = { title: string; onConfirm: () => Promise<void> };
const mockShowDialog = jest.fn<void, [string, DialogOptions]>();
jest.mock("@/contexts/DialogProvider", () => ({ useDialog: () => ({ showDialog: mockShowDialog }) }));
const mockShowSnackbar = jest.fn();
jest.mock("@/contexts/SnackbarProvider", () => ({ useSnackbar: () => ({ showSnackbar: mockShowSnackbar }) }));
const mockCallBackend = jest.fn();
jest.mock("@/hooks/useAPICall", () => ({ useAPICall: () => ({ callBackend: mockCallBackend }) }));
jest.mock("@/hooks/useLogger", () => ({ useLogger: () => ({ logFrontendEvent: jest.fn() }) }));
jest.mock("@/lib/i18n", () => ({
	__esModule: true,
	default: { t: (key: string, options?: { name?: string }) => (options?.name ? `${key}:${options.name}` : key) },
}));
const mockInsertReaction = jest.fn();
jest.mock("@/lib/reactions", () => ({ insertReaction: (input: unknown) => mockInsertReaction(input) }));
const mockHide = jest.fn();
const mockShow = jest.fn();
jest.mock("@/stores/useDishMediaEntriesStore", () => ({
	useDishMediaEntriesStore: { getState: () => ({ hideUserContent: mockHide, showUserContent: mockShow }) },
}));
const mockBump = jest.fn();
jest.mock("@/features/myDishes/stores/useMyDishesRevisionStore", () => ({ bumpMyDishesRevision: () => mockBump() }));

import { useBlockUser } from "./useBlockUser";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const hook = () => {
	let value!: ReturnType<typeof useBlockUser>;
	const Probe = () => {
		value = useBlockUser();
		return null;
	};
	act(() => {
		TestRenderer.create(<Probe />);
	});
	return value;
};

const onBlocked = jest.fn();
const confirm = (name: string | null = "太郎") => {
	hook().confirmBlock({ userId: "u1", name }, onBlocked);
	return mockShowDialog.mock.calls[0][1];
};

beforeEach(() => {
	jest.clearAllMocks();
	mockInsertReaction.mockResolvedValue(undefined);
	mockCallBackend.mockResolvedValue({});
});

it("確認するまでは保存しない。題名に相手の名前を入れ、分からない場合は入れない", () => {
	expect(confirm().title).toBe("UserBlock.title:太郎");
	expect(mockInsertReaction).not.toHaveBeenCalled();
	mockShowDialog.mockClear();
	expect(confirm(null).title).toBe("UserBlock.titleWithoutName");
	mockShowDialog.mockClear();
	expect(confirm("unknown").title).toBe("UserBlock.titleWithoutName");
});

it("確認すると、利用者へのブロックとして 1 回だけ保存し、一覧から除く", async () => {
	await confirm().onConfirm();
	expect(mockInsertReaction.mock.calls).toEqual([[{ target_type: "users", target_id: "u1", action_type: "block" }]]);
	expect(mockHide).toHaveBeenCalledWith("u1");
	expect(onBlocked).toHaveBeenCalledTimes(1);
	expect(mockBump).toHaveBeenCalledTimes(1);
});

it("保存に失敗したら一覧に残し、確認の画面に失敗を伝える", async () => {
	mockInsertReaction.mockRejectedValue(new Error("network"));
	await expect(confirm().onConfirm()).rejects.toThrow("network");
	expect(mockHide).not.toHaveBeenCalled();
	expect(onBlocked).not.toHaveBeenCalled();
});

it("1 回目が届いていて再試行が重複になった場合は、ブロックできたものとする", async () => {
	mockInsertReaction.mockRejectedValue(new Error("duplicate key value violates unique constraint"));
	await confirm().onConfirm();
	expect(mockHide).toHaveBeenCalledWith("u1");
	expect(onBlocked).toHaveBeenCalledTimes(1);
});

it("「元に戻す」は API で取り消し、一覧に戻す", async () => {
	hook().notifyBlocked("u1");
	const [message, options] = mockShowSnackbar.mock.calls[0];
	expect(message).toBe("UserBlock.done");
	await act(async () => options.action.onPress());
	expect(mockCallBackend).toHaveBeenCalledWith(
		"v1/users/me/blocked-users/u1",
		expect.objectContaining({ method: "DELETE" }),
	);
	expect(mockShow).toHaveBeenCalledWith("u1");
	expect(mockShowSnackbar).toHaveBeenLastCalledWith("Settings.blockedUsers.unblocked");
});

it("取り消しに失敗したら、一覧に戻さずに失敗を伝える", async () => {
	mockCallBackend.mockRejectedValue(new Error("x"));
	hook().notifyBlocked("u1");
	await act(async () => mockShowSnackbar.mock.calls[0][1].action.onPress());
	expect(mockShow).not.toHaveBeenCalled();
	expect(mockShowSnackbar).toHaveBeenLastCalledWith("Common.error");
});
