/**
 * #2234 店舗を探した結果の画面で、表示できる店舗が無いときの案内を、本物のストアで固定する。
 *
 * - 0 件・通信の切断・サーバーの失敗を取り違えない
 * - 「再試行」は、同じ条件で取得し直してから画面を開き直す
 */
import React, { act } from "react";
import TestRenderer from "react-test-renderer";
import { startDishSearch } from "@/features/dishMedia/lib/dishSearch";
import { useNoStoresNotice } from "@/features/search/hooks/useNoStoresNotice";
import type { ApiError } from "@/hooks/useAPICall";
import { selectIdsByKey, useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";

const mockShowDialog = jest.fn();
jest.mock("@/contexts/DialogProvider", () => ({ useDialog: () => ({ showDialog: mockShowDialog }) }));
jest.mock("@/features/maps/hooks/useMapsEmbedModal", () => ({
	useMapsEmbedModal: () => ({ showMapsEmbedModal: jest.fn() }),
}));
const mockLog = jest.fn();
jest.mock("@/hooks/useLogger", () => ({ useLogger: () => ({ logFrontendEvent: mockLog }) }));
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));

const KEY = "cat:Q1";
const leave = jest.fn();
const reopen = jest.fn();
function Result() {
	useNoStoresNotice({ entriesKey: KEY, source: "test", leave, reopen });
	return null;
}
let tree: TestRenderer.ReactTestRenderer | null = null;
const search = async (fetchIds: () => Promise<string[]>) => {
	await act(async () => startDishSearch(KEY, { dishName: "焼き鳥", location: null, fetchIds }));
	await act(async () => {
		tree = TestRenderer.create(<Result />);
	});
};
const reasons = () =>
	mockLog.mock.calls
		.filter(([{ event_name }]) => event_name === "google_maps_fallback_dialog_shown")
		.map(([{ payload }]) => payload.fallbackReason);
const failure = (extra: Partial<ApiError>): ApiError => ({ code: "http_error", message: "失敗", ...extra });

beforeEach(() => {
	(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
	jest.clearAllMocks();
	useDishMediaEntriesStore.getState().clearByKey();
});
afterEach(() => act(() => tree?.unmount()));

it.each([
	["0 件", () => Promise.resolve([]), "empty"],
	["通信の切断", () => Promise.reject(failure({ code: "network_error", status: 0 })), "offline"],
	["時間内に応答なし", () => Promise.reject(failure({ code: "network_error", timedOut: true })), "fetch_failed"],
	["サーバーの失敗", () => Promise.reject(failure({ status: 500 })), "fetch_failed"],
])("%s を区別して 1 回だけ案内し、前の画面へ戻す", async (_name, fetchIds, reason) => {
	await search(fetchIds);
	expect(reasons()).toEqual([reason]);
	expect(leave).toHaveBeenCalledTimes(1);
});

it("再試行は、同じ条件で取得し直してから画面を開き直す", async () => {
	const fetchIds = jest
		.fn()
		.mockRejectedValueOnce(failure({ status: 500 }))
		.mockResolvedValueOnce(["m1"]);
	await search(fetchIds);
	await act(async () => mockShowDialog.mock.calls[0][1].onConfirm());
	expect(reopen).toHaveBeenCalledTimes(1);
	expect(selectIdsByKey(KEY, "dish_media")(useDishMediaEntriesStore.getState())).toMatchObject({
		ids: ["m1"],
		error: null,
		isOffline: false,
	});
});

it("店舗がある場合は、何も出さない", async () => {
	await search(() => Promise.resolve(["m1"]));
	expect(mockShowDialog).not.toHaveBeenCalled();
	expect(leave).not.toHaveBeenCalled();
});
