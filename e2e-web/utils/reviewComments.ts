import type { Page } from "@playwright/test";
import type {
	DishMediaEntry,
	DishReviewComment,
	NotificationItem,
	QueryDishReviewCommentsResponse,
	QueryMeBlockedUsersResponse,
} from "@shared/api/v1/res";
import { COMMENT_NOTICE } from "@shared/domain/reviewComment";
import { mockSignIn, USER_ID } from "./guestBooking";
import { buildMockDishMediaEntry, restaurantSubPath } from "./restaurantDetail";

/**
 * #2403 レビューへのコメントと利用者のブロックの API を、ブラウザの中で差し替える。
 *
 * 【設計】
 * - 返す形は shared の型で組む。契約が変われば、ここの型検査が落ちる
 * - コメントの登録・削除と、ブロックの状態だけを持つ。件数と並びの計算は、api の試験が見ている
 * - 実際の API・DB・ログインには、何も送らない
 */
export const FEED_PATH = restaurantSubPath("feed");
/** 店舗の提案と同じカードで、2 件の投稿を表示する */
export const CARDS_PATH = `/ja-JP/posts?ids=${[1, 2].map((n) => `00000000-0000-4000-8000-00000000030${n}`).join(",")}`;
/** コメントを付けるレビュー。1 件目の投稿に付いている */
export const REVIEW_ID = "00000000-0000-4000-8000-000000000401";

type Person = NonNullable<DishReviewComment["author"]>;
const person = (n: number, name: string): Person => ({
	id: `00000000-0000-4000-8000-00000000020${n}`,
	display_name: name,
});
/** 1 件目の投稿と、そのレビューを書いた人 */
export const WRITER = person(1, "見本 花子");
export const KENTA = person(2, "けんた");
export const MIO = person(3, "みお");
export const STORE = "見本酒場";

export const commentId = (n: number) => `00000000-0000-4000-8000-${String(5_000 + n).padStart(12, "0")}`;
export const comment = (n: number, over: Partial<DishReviewComment> = {}): DishReviewComment => ({
	id: commentId(n),
	body: `${n}件目のコメント`,
	createdAt: new Date(Date.now() - (600 - n) * 60_000).toISOString(),
	author: KENTA,
	store: null,
	replyTo: null,
	isMine: false,
	...over,
});
/** 利用者のコメント、店舗の返信、別の利用者のコメント */
export const THREAD: DishReviewComment[] = [
	comment(1),
	comment(2, { author: null, store: { name: STORE }, replyTo: { id: commentId(1), isAvailable: true } }),
	comment(3, { author: MIO }),
];

const post = (n: number, writer: Person): DishMediaEntry => {
	const entry = buildMockDishMediaEntry();
	return {
		...entry,
		dish_media: { ...entry.dish_media, id: `00000000-0000-4000-8000-00000000030${n}`, user_id: writer.id },
		dish_reviews: [
			{
				id: n === 1 ? REVIEW_ID : `00000000-0000-4000-8000-00000000040${n}`,
				dish_id: entry.dish.id,
				user_id: writer.id,
				username: writer.display_name,
				comment: `${writer.display_name}のレビュー`,
				comment_tr: {},
				original_language_code: "ja",
				rating: 4,
				created_dish_media_id: `00000000-0000-4000-8000-00000000030${n}`,
				created_at: new Date(Date.now() - 86_400_000).toISOString(),
				isLiked: false,
				isMine: false,
				likeCount: 0,
			},
		],
	} as unknown as DishMediaEntry;
};

export type CommentScene = {
	comments?: DishReviewComment[];
	isGuest?: boolean;
	isPublic?: boolean;
	/** 投稿を 1 件目だけにする */
	hasOnePost?: boolean;
	/** この回数だけ、送信を通信の失敗にする */
	sendFailures?: number;
};
export type SentComment = { id: string; body: string; parentCommentId?: string };

export async function mockReviewComments(page: Page, scene: CommentScene = {}) {
	const { isGuest = false, isPublic = true } = scene;
	let comments = scene.comments ?? THREAD;
	let sendFailures = scene.sendFailures ?? 0;
	const sent: SentComment[] = [];
	const blocked = new Set<string>();
	const isShown = (author: { id: string } | null) => !author || !blocked.has(author.id);
	const shownComments = () => comments.filter(({ author }) => isShown(author));
	const posts = () =>
		[post(1, WRITER), ...(scene.hasOnePost ? [] : [post(2, KENTA)])]
			.filter(({ dish_media }) => !blocked.has(dish_media.user_id ?? ""))
			.map((entry) => ({
				...entry,
				dish_reviews: entry.dish_reviews.map((review) => ({
					...review,
					commentCount: review.id === REVIEW_ID ? shownComments().length : 0,
				})),
			}));

	// 後から登録したものが優先される。最初の 1 本は、画面の確認に関係しない API の受け皿
	await page.route(/\/v1\//, (route) => route.fulfill({ json: { success: true, data: null } }));
	await page.route(/\/health$/, (route) => route.fulfill({ json: { status: "ok" } }));
	await mockSignIn(page, isGuest);
	await page.route(/config\.json(\?.*)?$/, (route) =>
		route.fulfill({ json: { data: [{ key: "v1_review_comments_enabled", value: String(isPublic) }] } }),
	);
	await page.route(/\/v1\/restaurants\/[^/?]+\/dish-media(\?.*)?$/, (route) =>
		route.fulfill({ json: { success: true, data: { data: posts(), nextCursor: null } } }),
	);
	await page.route(/\/v1\/dish-media\?ids=/, (route) =>
		route.fulfill({ json: { success: true, data: { items: posts(), notFound: [] } } }),
	);
	await page.route(new RegExp(`/v1/dish-reviews/${REVIEW_ID}/comments`), (route) => {
		const request = route.request();
		const { pathname, searchParams } = new URL(request.url());
		if (request.method() === "GET") {
			const from = Number(searchParams.get("cursor") ?? 0);
			const shown = shownComments();
			const data: QueryDishReviewCommentsResponse = {
				data: shown.slice(from, from + 30),
				nextCursor: from + 30 < shown.length ? String(from + 30) : null,
			};
			return route.fulfill({ json: { success: true, data } });
		}
		if (request.method() === "DELETE") {
			const id = pathname.split("/").pop()!;
			comments = comments.filter((item) => item.id !== id);
			return route.fulfill({ json: { success: true, data: { id } } });
		}
		const input = request.postDataJSON() as SentComment;
		sent.push(input);
		if (sendFailures-- > 0) return route.abort("internetdisconnected");
		const created = comment(599, {
			id: input.id,
			body: input.body,
			author: { id: USER_ID, display_name: "自分" },
			replyTo: input.parentCommentId ? { id: input.parentCommentId, isAvailable: true } : null,
			isMine: true,
		});
		comments = [...comments, created];
		return route.fulfill({ json: { success: true, data: created } });
	});
	await page.route(/\/rest\/v1\/reactions/, (route) => {
		const input = route.request().postDataJSON() as { target_type: string; target_id: string; action_type: string };
		if (input.target_type === "users" && input.action_type === "block") blocked.add(input.target_id);
		return route.fulfill({ status: 201, body: "" });
	});
	await page.route(/\/v1\/users\/me\/blocked-users/, (route) => {
		if (route.request().method() === "DELETE") {
			blocked.delete(new URL(route.request().url()).pathname.split("/").pop()!);
			return route.fulfill({ json: { success: true, data: { isUnblocked: true } } });
		}
		const data: QueryMeBlockedUsersResponse = {
			data: [WRITER, KENTA, MIO].filter(({ id }) => blocked.has(id)) as QueryMeBlockedUsersResponse["data"],
			nextCursor: null,
		};
		return route.fulfill({ json: { success: true, data } });
	});

	const now = new Date().toISOString();
	const notice = (n: number, kind: "reply" | "comment", isAvailable: boolean) =>
		({
			notification: {
				id: `00000000-0000-4000-8000-00000000060${n}`,
				action_type: kind,
				target_table: COMMENT_NOTICE,
				target_id: commentId(3),
				actor_ids: [MIO.id],
				idempotency_key: `notice-${n}`,
				created_at: now,
				updated_at: now,
			},
			actors: [MIO],
			...(isAvailable
				? { reviewComment: { dishReviewId: REVIEW_ID, storeName: null }, dishMediaEntries: posts()[0] }
				: {}),
		}) as unknown as NotificationItem;
	await page.route(/\/v1\/notifications(\?.*)?$/, (route) =>
		route.fulfill({
			json: {
				success: true,
				data: { data: [notice(1, "reply", true), notice(2, "comment", false)], nextCursor: null },
			},
		}),
	);
	await page.route(/\/v1\/notifications\/unread-count/, (route) =>
		route.fulfill({ json: { success: true, data: { unread: 0 } } }),
	);
	return { sent, blocked };
}
