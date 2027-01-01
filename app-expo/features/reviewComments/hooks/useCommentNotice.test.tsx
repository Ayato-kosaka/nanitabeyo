// #2403 コメント・返信のお知らせを選んだときに開くもの。
import { act } from "react";
import TestRenderer from "react-test-renderer";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
const mockShowSnackbar = jest.fn();
jest.mock("@/contexts/SnackbarProvider", () => ({ useSnackbar: () => ({ showSnackbar: mockShowSnackbar }) }));
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));
jest.mock("@/lib/i18n", () => ({ __esModule: true, default: { t: (key: string) => key } }));
let mockFlag = "true";
jest.mock("@/lib/remoteConfig", () => ({ getRemoteConfig: () => ({ v1_review_comments_enabled: mockFlag }) }));

import { useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";
import type { NotificationItem } from "@shared/api/v1/res";
import { useCommentNotice } from "./useCommentNotice";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let value!: ReturnType<typeof useCommentNotice>;
const Probe = () => {
	value = useCommentNotice();
	return null;
};

const post = (deletedAt: string | null = null) => ({
	dish_media: { id: "p1", user_id: "u1", deleted_at: deletedAt },
	restaurant: { id: "s1", name: "テスト店" },
	dish: { id: "d1" },
	dish_reviews: [{ id: "r1", user_id: "u2", created_dish_media_id: "p1" }],
});
const notice = (over: Record<string, unknown> = {}) =>
	({
		notification: { id: "n1", target_id: "c1", target_table: "dish_review_comments", action_type: "reply" },
		actors: [],
		reviewComment: { dishReviewId: "r1", storeName: null },
		dishMediaEntries: post(),
		...over,
	}) as unknown as NotificationItem;
const open = (item: NotificationItem) => act(() => value.openCommentNotice(item));

beforeEach(() => {
	jest.clearAllMocks();
	mockFlag = "true";
	useDishMediaEntriesStore.getState().clearByKey();
	act(() => {
		TestRenderer.create(<Probe />);
	});
});

it("投稿を開き、そのコメントの ID を渡す", () => {
	open(notice());
	expect(mockPush).toHaveBeenCalledWith({
		pathname: "/[locale]/(tabs)/notifications/feed",
		params: { locale: "ja-JP", idType: "dish_reviews", commentId: "c1" },
	});
	expect(useDishMediaEntriesStore.getState().reviewIdsByKey.notification).toEqual(["r1"]);
});

it.each([
	["写真の無いレビュー", { dishMediaEntries: undefined }],
	["写真が削除されたレビュー", { dishMediaEntries: post("2026-12-01T00:00:00.000Z") }],
])("%s は、お知らせの画面の上にコメントを開く", (_name, over) => {
	open(notice(over));
	expect(mockPush).not.toHaveBeenCalled();
	expect(value.sheetTarget).toEqual({ reviewId: "r1", focusCommentId: "c1" });
	act(() => value.closeSheet());
	expect(value.sheetTarget).toBeNull();
});

it("表示できないコメントは、その旨を伝えて画面を移らない", () => {
	open(notice({ reviewComment: undefined }));
	mockFlag = "false";
	open(notice());
	expect(mockShowSnackbar.mock.calls).toEqual([["ReviewComments.unavailable"], ["ReviewComments.unavailable"]]);
	expect(mockPush).not.toHaveBeenCalled();
	expect(value.sheetTarget).toBeNull();
});
