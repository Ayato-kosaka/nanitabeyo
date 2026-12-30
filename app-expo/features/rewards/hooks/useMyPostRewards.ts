import type { PostReward } from "@shared/contracts/rewards";
import { useCallback, useMemo, useRef, useState } from "react";
import { useFocusedLoad } from "@/features/rewards/hooks/useFocusedLoad";
import { useRewardsApi } from "@/features/rewards/hooks/useRewardsApi";
import { asApiList } from "@/lib/apiList";

type More = { items: PostReward[]; nextCursor: string | null };

/** 自分の報酬と、対象の投稿。投稿は下まで見ると続きを読む */
export function useMyPostRewards(userId: string) {
	const api = useRewardsApi();
	const loaded = useFocusedLoad(`post-rewards:${userId}`, (signal) => api.mine(signal));
	const first = loaded.data?.posts;
	const [more, setMore] = useState<{ of: unknown; page: More } | null>(null);
	const [isLoadingMore, setIsLoadingMore] = useState(false);
	const loadingRef = useRef(false);
	// 1 ページ目を取り直したら、続きも先頭から読み直す
	const page = more && more.of === first ? more.page : null;
	const nextCursor = page ? page.nextCursor : (first?.nextCursor ?? null);
	const posts = useMemo(() => {
		const seen = new Set<string>();
		return [...asApiList(first?.items), ...(page?.items ?? [])].filter(
			({ dishMediaId }) => !seen.has(dishMediaId) && seen.add(dishMediaId),
		);
	}, [first, page]);
	const loadMore = useCallback(async () => {
		if (!nextCursor || loadingRef.current) return;
		loadingRef.current = true;
		setIsLoadingMore(true);
		try {
			const next = await api.morePosts(nextCursor);
			setMore({
				of: first,
				page: { items: [...(page?.items ?? []), ...asApiList(next.items)], nextCursor: next.nextCursor ?? null },
			});
		} catch {
			// 続きが出ないだけ。もう一度下まで見ると読み直す
		} finally {
			loadingRef.current = false;
			setIsLoadingMore(false);
		}
	}, [api, first, nextCursor, page]);
	return { ...loaded, posts, loadMore, isLoadingMore };
}
