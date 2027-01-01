// #2403 コメントの画面。読み込み・送信・再送・返信・削除・ブロック・ログインの入口を、API を差し替えて固定する。
import React, { act } from "react";
import TestRenderer, { type ReactTestRenderer } from "react-test-renderer";

jest.mock(
	"lucide-react-native",
	() =>
		new Proxy(
			{},
			{
				get: () =>
					function MockIcon() {
						return null;
					},
			},
		),
);
jest.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/hooks/useLoginHref", () => ({ useLoginHref: () => "/login" }));
jest.mock("@/hooks/useLocale", () => ({ useLocale: () => ({ locale: "ja-JP" }) }));
jest.mock("@/hooks/useLogger", () => ({ useLogger: () => ({ logFrontendEvent: jest.fn() }) }));
jest.mock("@/hooks/useSheetBottomPadding", () => ({ useSheetBottomPadding: () => 0 }));
jest.mock("@/lib/frontend-utils", () => ({ dateStringToTimestamp: () => "1分前" }));
jest.mock("@/lib/i18n", () => ({
	__esModule: true,
	default: {
		t: (key: string, options?: Record<string, unknown>) =>
			options ? `${key}:${Object.values(options).join(",")}` : key,
	},
}));
jest.mock("@/lib/uuid", () => ({ generateUUID: () => require("crypto").randomUUID() }));
jest.mock("@/components/Stars", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/UserAvatar", () => ({ UserAvatar: () => null }));
jest.mock("@/components/LoadingIndicator", () => ({ LoadingIndicator: () => null }));
jest.mock("@/components/PrimaryButton", () => ({
	PrimaryButton: (props: Record<string, unknown>) => {
		const { View } = require("react-native");
		return <View {...props} />;
	},
}));
jest.mock("@/features/dishMedia/components/ReportContentSheet", () => ({ ReportContentSheet: () => null }));
let mockUser: { id: string; is_anonymous: boolean } | null;
jest.mock("@/contexts/AuthProvider", () => ({ useAuth: () => ({ user: mockUser }) }));
const mockConfirm = jest.fn();
jest.mock("@/contexts/DialogProvider", () => ({
	DialogProvider: ({ children }: { children: React.ReactNode }) => children,
	useDialog: () => ({ confirm: mockConfirm, handleBack: () => false }),
}));
const mockNotifyBlocked = jest.fn();
const mockUnblock = jest.fn();
jest.mock("@/features/userBlocks/useBlockUser", () => ({
	UNDO_DURATION_MS: 10_000,
	useBlockUser: () => ({
		// 確認の画面で承諾したものとする
		confirmBlock: ({ userId }: { userId: string }, onBlocked: () => void) => {
			const { useDishMediaEntriesStore } = require("@/stores/useDishMediaEntriesStore");
			useDishMediaEntriesStore.getState().hideUserContent(userId);
			onBlocked();
		},
		notifyBlocked: mockNotifyBlocked,
		unblockUser: mockUnblock,
	}),
}));
type Call = [path: string, options: { method: string; requestPayload: Record<string, unknown> }];
const mockCallBackend = jest.fn<Promise<unknown>, Call>();
jest.mock("@/hooks/useAPICall", () => ({ useAPICall: () => ({ callBackend: mockCallBackend }) }));

import { useDishMediaEntriesStore, type DishReview } from "@/stores/useDishMediaEntriesStore";
import type { DishReviewComment } from "@shared/api/v1/res";
import { ReviewCommentsSheet } from "./ReviewCommentsSheet";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ME = "me";
const time = (n: number) => new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString();
const comment = (n: number, over: Partial<DishReviewComment> = {}) =>
	({
		id: `c${n}`,
		body: `本文${n}`,
		createdAt: time(n),
		author: { id: `u${n}`, display_name: `名前${n}` },
		store: null,
		isMine: false,
		replyTo: null,
		...over,
	}) as unknown as DishReviewComment;

/** API の代わり。30 件ずつ返し、同じ ID の登録は 1 件にする */
let saved: DishReviewComment[];
let sendFailures: unknown[];
const posts = () =>
	mockCallBackend.mock.calls.filter(([, { method }]) => method === "POST").map(([, o]) => o.requestPayload);
const gets = () => mockCallBackend.mock.calls.filter(([, { method }]) => method === "GET");
const respond = async (...[path, { method, requestPayload }]: Call): Promise<unknown> => {
	if (method === "GET") {
		const from = Number(requestPayload.cursor ?? 0);
		const next = from + 30;
		return { data: saved.slice(from, next), nextCursor: next < saved.length ? String(next) : null };
	}
	if (method === "DELETE") {
		saved = saved.filter(({ id }) => !path.endsWith(`/${id}`));
		return {};
	}
	if (sendFailures.length > 0) throw sendFailures.shift();
	const { id, body, parentCommentId } = requestPayload as { id: string; body: string; parentCommentId?: string };
	const created = comment(59, {
		id,
		body,
		isMine: true,
		author: { id: ME, display_name: "自分" } as DishReviewComment["author"],
		replyTo: parentCommentId ? ({ id: parentCommentId, isAvailable: true } as DishReviewComment["replyTo"]) : null,
	});
	saved = [...saved, created];
	return created;
};

let tree: ReactTestRenderer;
const onClose = jest.fn();
const render = async (props: Partial<React.ComponentProps<typeof ReviewCommentsSheet>> = {}) => {
	await act(async () => {
		tree = TestRenderer.create(<ReviewCommentsSheet visible reviewId="r1" postId="p1" onClose={onClose} {...props} />);
	});
};
const close = () => act(() => tree.unmount());
const find = (testID: string) => tree.root.findAll((node) => node.props?.testID === testID)[0];
const press = async (testID: string) => {
	const target = tree.root.findAll(
		(node) => node.props?.testID === testID && typeof node.props.onPress === "function" && !node.props.disabled,
	)[0];
	await act(async () => target?.props.onPress());
};
const type = (text: string) => act(async () => find("review-comment-input").props.onChangeText(text));
const shownIds = () => [
	...new Set(
		tree.root
			.findAll((node) => /^review-comment-c?[0-9a-f-]+$/.test(node.props?.testID ?? ""))
			.map((node) => node.props.testID.replace("review-comment-", "")),
	),
];
const commentCount = () => useDishMediaEntriesStore.getState().reviewsByReviewId.r1?.commentCount;
const networkError = { code: "network_error" };

beforeEach(() => {
	jest.clearAllMocks();
	mockUser = { id: ME, is_anonymous: false };
	saved = [comment(1), comment(2), comment(3)];
	sendFailures = [];
	mockCallBackend.mockImplementation(respond);
	mockUnblock.mockResolvedValue(undefined);
	useDishMediaEntriesStore.getState().clearByKey();
	useDishMediaEntriesStore.setState({
		reviewsByReviewId: {
			r1: { id: "r1", user_id: "writer", username: "書いた人", comment: "おいしい", commentCount: 3 } as DishReview,
		},
	});
});
afterEach(async () => {
	// 下書きは画面を閉じても残る。次の試験に残さない
	if (find("review-comment-input")) await type("");
	await press("review-comment-cancel-reply");
	close();
});

describe("読み込み", () => {
	it("古い順に表示し、最後まで読み込んだら写真の下の件数を合わせる", async () => {
		saved = [comment(1), comment(2)];
		await render();
		expect(shownIds()).toEqual(["c1", "c2"]);
		expect(commentCount()).toBe(2);
	});

	it("続きは、下まで来たときに 30 件ずつ読み込む", async () => {
		saved = Array.from({ length: 35 }, (_, index) => comment(index + 1));
		await render();
		expect(shownIds()).toHaveLength(30);
		const nativeEvent = {
			contentOffset: { y: 2000 },
			contentSize: { height: 2500 },
			layoutMeasurement: { height: 400 },
		};
		await act(async () => find("review-comments-list").props.onScroll({ nativeEvent }));
		expect(shownIds()).toHaveLength(35);
		expect(gets()).toHaveLength(2);
		await act(async () => find("review-comments-list").props.onScroll({ nativeEvent }));
		expect(gets()).toHaveLength(2);
	});

	it("0 件の表示は、読み込みが終わってから出す", async () => {
		saved = [];
		await render();
		expect(find("review-comments-empty")).toBeDefined();
		expect(find("review-comments-loading")).toBeUndefined();
	});

	it("読み込みに失敗したら理由と再試行を出し、0 件とは表示しない", async () => {
		mockCallBackend.mockRejectedValueOnce(networkError);
		await render();
		expect(find("review-comments-error")).toBeDefined();
		expect(find("review-comments-empty")).toBeUndefined();
		await press("review-comments-retry");
		expect(shownIds()).toEqual(["c1", "c2", "c3"]);
	});

	it("レビューが表示できなくなっていたら、レビューの本文も、入力も、再試行も出さない", async () => {
		mockCallBackend.mockRejectedValue({ status: 404 });
		await render();
		expect(find("review-comments-error")).toBeDefined();
		expect(find("review-comments-target")).toBeUndefined();
		expect(find("review-comments-retry")).toBeUndefined();
		expect(find("review-comment-input")).toBeUndefined();
	});

	it("お知らせから開いたコメントは、2 ページ目にあっても見つかるまで読み込む", async () => {
		saved = Array.from({ length: 35 }, (_, index) => comment(index + 1));
		await render({ focusCommentId: "c33" });
		expect(gets()).toHaveLength(2);
		expect(find("review-comments-notice")).toBeUndefined();
	});

	it("お知らせから開いたコメントが無ければ、表示できないことを伝える", async () => {
		await render({ focusCommentId: "c99" });
		expect(JSON.stringify(tree.toJSON())).toContain("ReviewComments.unavailable");
	});
});

describe("送信", () => {
	it("送信すると入力を空にし、件数と一覧に加える", async () => {
		await render();
		await type("おいしそう");
		await press("review-comment-send");
		expect(posts()).toEqual([{ id: expect.any(String), body: "おいしそう" }]);
		expect(find("review-comment-input").props.value).toBe("");
		expect(shownIds()).toHaveLength(4);
		expect(commentCount()).toBe(4);
	});

	it("空白だけ、または 1,000 文字を超える本文は送信しない。残りは 100 文字から表示する", async () => {
		await render();
		for (const body of ["", " 　\n", "あ".repeat(1001)]) {
			await type(body);
			await press("review-comment-send");
		}
		expect(posts()).toHaveLength(0);
		await type("あ".repeat(899));
		expect(find("review-comment-remaining")).toBeUndefined();
		await type("あ".repeat(900));
		expect(find("review-comment-remaining").props.children).toBe("ReviewComments.remaining:100");
	});

	it("続けて押しても 1 回だけ送信する", async () => {
		await render();
		await type("連打");
		const { onPress } = find("review-comment-send").props;
		await act(async () => {
			onPress();
			onPress();
		});
		expect(posts()).toHaveLength(1);
	});

	it("失敗したら本文を残し、同じ ID で再送する", async () => {
		sendFailures = [networkError];
		await render();
		await type("届かない");
		await press("review-comment-send");
		expect(find("review-comment-send-error")).toBeDefined();
		expect(find("review-comment-input").props.value).toBe("届かない");
		await press("review-comment-resend");
		const [first, second] = posts();
		expect(second).toEqual(first);
		expect(find("review-comment-send-error")).toBeUndefined();
	});

	it("届いた後に応答だけ失われたコメントを、読み込み直してから再送しても、件数を 2 回加えない", async () => {
		sendFailures = [networkError];
		await render();
		await type("届いている");
		await press("review-comment-send");
		saved = [...saved, comment(59, { id: posts()[0].id as string, body: "届いている", isMine: true })];
		close();
		await render();
		expect(commentCount()).toBe(4);
		await press("review-comment-resend");
		await press("review-comment-send");
		expect(commentCount()).toBe(4);
		expect(shownIds()).toHaveLength(4);
	});

	it("失敗した後に本文を変えたら、別の ID で送信する", async () => {
		sendFailures = [networkError];
		await render();
		await type("1 回目");
		await press("review-comment-send");
		await type("2 回目");
		await press("review-comment-send");
		const [first, second] = posts();
		expect(second.id).not.toBe(first.id);
	});

	it("書きかけの本文は、画面を閉じても残る", async () => {
		await render();
		await type("書きかけ");
		close();
		await render();
		expect(find("review-comment-input").props.value).toBe("書きかけ");
	});
});

describe("返信・削除・ブロック", () => {
	it("返信は返信先の ID を付けて送信する。取り消せる", async () => {
		await render();
		await press("review-comment-reply-c2");
		expect(find("review-comment-replying")).toBeDefined();
		await press("review-comment-cancel-reply");
		expect(find("review-comment-replying")).toBeUndefined();
		await press("review-comment-reply-c2");
		await type("同感です");
		await press("review-comment-send");
		expect(posts()).toEqual([expect.objectContaining({ body: "同感です", parentCommentId: "c2" })]);
		expect(find("review-comment-replying")).toBeUndefined();
	});

	it.each([
		["ほかの人のコメント", {}, { report: true, block: true, delete: false }],
		["店舗の返信", { author: null, store: { id: "s", name: "店" } }, { report: true, block: false, delete: false }],
		["自分のコメント", { isMine: true }, { report: false, block: false, delete: true }],
	])("%s の「…」に、できる操作だけを出す", async (_name, over, expected) => {
		saved = [comment(1, over as Partial<DishReviewComment>)];
		await render();
		await press("review-comment-more-c1");
		const has = (name: string) => find(`review-comment-menu-${name}`) !== undefined;
		expect({ report: has("report"), block: has("block"), delete: has("delete") }).toEqual(expected);
	});

	it("自分のコメントは、確認してから削除し、件数を減らす", async () => {
		saved = [comment(1), comment(2, { isMine: true })];
		await render();
		mockConfirm.mockResolvedValueOnce(false);
		await press("review-comment-more-c2");
		await press("review-comment-menu-delete");
		expect(shownIds()).toEqual(["c1", "c2"]);
		mockConfirm.mockResolvedValueOnce(true);
		await press("review-comment-more-c2");
		await press("review-comment-menu-delete");
		expect(shownIds()).toEqual(["c1"]);
		expect(commentCount()).toBe(1);
	});

	it("ブロックした人のコメントを除き、「元に戻す」で戻す", async () => {
		await render();
		await press("review-comment-more-c2");
		await press("review-comment-menu-block");
		expect(shownIds()).toEqual(["c1", "c3"]);
		expect(commentCount()).toBe(2);
		await press("review-comments-undo");
		expect(mockUnblock).toHaveBeenCalledWith("u2");
		expect(shownIds()).toEqual(["c1", "c2", "c3"]);
	});

	it("表示できない返信先の位置に、削除されたとは書かない。ブロックでも表示されなくなるため", async () => {
		saved = [comment(1), comment(2), comment(3, { replyTo: { id: "c2", isAvailable: true } })];
		await render();
		expect(find("review-comment-missing")).toBeUndefined();
		await press("review-comment-more-c2");
		await press("review-comment-menu-block");
		expect(shownIds()).toEqual(["c1", "c3"]);
		const [text] = find("review-comment-missing").findAll((node) => (node.type as unknown) === "Text");
		expect(text.props.children).toBe("ReviewComments.unavailable");
	});

	it("レビューを書いた人をブロックしたら、画面を閉じて、後ろの画面で伝える", async () => {
		await render();
		await press("review-comments-target-more");
		await press("review-comment-menu-block");
		expect(onClose).toHaveBeenCalledTimes(1);
		expect(mockNotifyBlocked).toHaveBeenCalledWith("writer");
	});
});

describe("ログインしていない場合", () => {
	beforeEach(() => {
		mockUser = { id: "guest", is_anonymous: true };
	});

	it("読むことはできる。入力の代わりに、ログインの入口を出す", async () => {
		await render();
		expect(shownIds()).toEqual(["c1", "c2", "c3"]);
		expect(find("review-comment-input")).toBeUndefined();
	});

	it.each(["review-comments-login", "review-comment-reply-c1"])(
		"%s は、画面を閉じてからログインへ進む",
		async (testID) => {
			await render();
			await press(testID);
			expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(mockPush.mock.invocationCallOrder[0]);
			expect(mockPush).toHaveBeenCalledWith("/login");
		},
	);
});
