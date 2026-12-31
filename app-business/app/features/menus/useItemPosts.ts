import type { ItemPosts } from "@shared/contracts/menus";
import type { MenuItem } from "@shared/domain/menu";
import { useInfiniteQuery, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { apiFetch, storePath } from "../../lib/api";
import { useStore } from "../../lib/store";
import { menuKeys } from "./api";

const PAGE = 12;

const keyOf = (storeId: string, item: MenuItem) => [...menuKeys.posts(storeId, item.id), item.dishCategory?.id];
const fetchPosts = (
	storeId: string,
	itemId: string,
	query: { limit: number; cursor?: string },
	signal?: AbortSignal,
): Promise<ItemPosts> => apiFetch(storePath(storeId, `/menu-items/${itemId}/posts`), { signal, query });

/** 料理に関連付けた投稿と、候補の投稿。関連付けた投稿は、1 ページ目に全件が入る */
export function useItemPosts(item: MenuItem) {
	const { store } = useStore();
	return useInfiniteQuery({
		queryKey: keyOf(store.id, item),
		initialPageParam: null as string | null,
		queryFn: ({ signal, pageParam }) =>
			fetchPosts(store.id, item.id, { limit: PAGE, ...(pageParam && { cursor: pageParam }) }, signal),
		getNextPageParam: (page) => page.candidates.nextCursor,
	});
}

/**
 * 料理の種類を変更した後に、変更前の種類に残った投稿の件数。関連付けた投稿の、保存の前と後の件数の差とする。
 * 数えられない場合は、保存の結果に含まれる件数（店舗が追加した投稿のうち、移せなかったもの）を返す。
 */
export async function countLeftPosts(
	client: QueryClient,
	storeId: string,
	before: MenuItem,
	keptPostCount: number,
): Promise<number> {
	const linked = client.getQueryData<InfiniteData<ItemPosts>>(keyOf(storeId, before))?.pages[0].linked.length ?? 0;
	if (linked === 0) return keptPostCount;
	try {
		const now = await fetchPosts(storeId, before.id, { limit: 1 });
		return Math.max(keptPostCount, linked - now.linked.length);
	} catch {
		return keptPostCount;
	}
}
