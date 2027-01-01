import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAPICall, type ApiError } from "@/hooks/useAPICall";
import { asApiList } from "@/lib/apiList";
import { useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";
import type { CreateDishReviewCommentDto, QueryDishReviewCommentsDto } from "@shared/api/v1/dto";
import type {
	CreateDishReviewCommentResponse,
	DeleteDishReviewCommentResponse,
	DishReviewComment,
	QueryDishReviewCommentsResponse,
} from "@shared/api/v1/res";
import { mergeComments } from "../threads";

type Loaded = {
	comments: DishReviewComment[];
	/** 続きの位置。undefined は 1 ページ目をまだ読み込んでいない、null は最後まで読み込んだ */
	cursor: string | null | undefined;
	isLoading: boolean;
	error: ApiError | null;
};

const INITIAL: Loaded = { comments: [], cursor: undefined, isLoading: false, error: null };

/** 写真の下の「コメント N件」を、この画面で分かった件数に合わせる */
const syncCount = (reviewId: string, count: (current: number) => number) =>
	useDishMediaEntriesStore.getState().updateReview(reviewId, (review) => {
		const next = Math.max(0, count(review.commentCount ?? 0));
		return next === review.commentCount ? review : { ...review, commentCount: next };
	});

/** 1 件のレビューへのコメントの、読み込み・送信・削除 */
export function useReviewComments(reviewId: string) {
	const { callBackend } = useAPICall();
	const [loaded, setLoaded] = useState(INITIAL);
	/** 続けて読み込む処理が、描画を待たずに最新の位置を読むための複製 */
	const latest = useRef(INITIAL);
	const inFlight = useRef<Promise<boolean> | null>(null);
	const [hiddenAuthorIds, setHiddenAuthorIds] = useState<ReadonlySet<string>>(new Set());

	const update = useCallback((patch: Partial<Loaded>) => {
		latest.current = { ...latest.current, ...patch };
		setLoaded(latest.current);
	}, []);

	const path = `v1/dish-reviews/${reviewId}/comments`;

	/** 次の 1 ページを読み込む。読み込めたら true */
	const loadMore = useCallback((): Promise<boolean> => {
		if (inFlight.current) return inFlight.current;
		const { cursor } = latest.current;
		if (cursor === null) return Promise.resolve(false);
		const run = async () => {
			update({ isLoading: true, error: null });
			try {
				const page = await callBackend<QueryDishReviewCommentsDto, QueryDishReviewCommentsResponse>(path, {
					method: "GET",
					requestPayload: cursor ? { cursor } : {},
				});
				update({
					comments: mergeComments(latest.current.comments, asApiList(page.data)),
					cursor: page.nextCursor ?? null,
					isLoading: false,
				});
				return true;
			} catch (error) {
				update({ isLoading: false, error: error as ApiError });
				return false;
			} finally {
				inFlight.current = null;
			}
		};
		inFlight.current = run();
		return inFlight.current;
	}, [callBackend, path, update]);

	useEffect(() => {
		void loadMore();
	}, [loadMore]);

	/** そのコメントが見つかるまで続きを読み込む。表示できないコメントなら false、途中で失敗したら null */
	const loadUntil = useCallback(
		async (commentId: string): Promise<boolean | null> => {
			const isFound = () => latest.current.comments.some(({ id }) => id === commentId);
			while (!isFound() && latest.current.cursor !== null) {
				if (!(await loadMore())) return null;
			}
			return isFound();
		},
		[loadMore],
	);

	const send = useCallback(
		async (input: CreateDishReviewCommentDto): Promise<DishReviewComment> => {
			const created = await callBackend<CreateDishReviewCommentDto, CreateDishReviewCommentResponse>(path, {
				method: "POST",
				requestPayload: input,
			});
			// 1 回目が届いた後に応答だけ失われ、読み込み直してから再送した場合は、もう件数に入っている
			if (!latest.current.comments.some(({ id }) => id === created.id)) syncCount(reviewId, (count) => count + 1);
			// 自分のコメントは一番新しい。間を飛ばして表示しないよう、先に残りを読み込む
			while (latest.current.cursor !== null && (await loadMore()));
			update({ comments: mergeComments(latest.current.comments, [created]) });
			return created;
		},
		[callBackend, loadMore, path, reviewId, update],
	);

	const remove = useCallback(
		async (commentId: string): Promise<void> => {
			await callBackend<Record<string, never>, DeleteDishReviewCommentResponse>(`${path}/${commentId}`, {
				method: "DELETE",
				requestPayload: {},
			});
			syncCount(reviewId, (count) => count - 1);
			update({ comments: latest.current.comments.filter(({ id }) => id !== commentId) });
		},
		[callBackend, path, reviewId, update],
	);

	/** ブロックした利用者のコメントを除く。取り消すと元の位置に戻る */
	const setAuthorHidden = useCallback((userId: string, isHidden: boolean) => {
		setHiddenAuthorIds((current) => {
			const next = new Set(current);
			if (isHidden) next.add(userId);
			else next.delete(userId);
			return next;
		});
	}, []);

	const comments = useMemo(
		() => loaded.comments.filter(({ author }) => !author || !hiddenAuthorIds.has(author.id)),
		[loaded.comments, hiddenAuthorIds],
	);

	// 最後まで読み込めば、件数が確定する。ほかの人の追加・削除とブロックも、ここで反映する
	const isComplete = loaded.cursor === null;
	useEffect(() => {
		if (isComplete) syncCount(reviewId, () => comments.length);
	}, [isComplete, comments.length, reviewId]);

	return {
		comments,
		isComplete,
		isLoading: loaded.isLoading,
		error: loaded.error,
		loadMore,
		loadUntil,
		send,
		remove,
		setAuthorHidden,
	};
}
