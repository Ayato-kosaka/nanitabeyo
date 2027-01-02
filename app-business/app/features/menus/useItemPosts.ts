import type { ItemPostCounts, ItemPosts } from "@shared/contracts/menus";
import type { MenuItem } from "@shared/domain/menu";
import { useInfiniteQuery, useQuery, type QueryClient } from "@tanstack/react-query";
import { apiFetch, storePath } from "../../lib/api";
import { useStore } from "../../lib/store";
import { menuKeys } from "./api";

const PAGE = 12;

const keyOf = (storeId: string, item: MenuItem) => [...menuKeys.posts(storeId, item.id), item.dishCategory?.id];
const pathOf = (storeId: string, itemId: string) => storePath(storeId, `/menu-items/${itemId}/posts`);

/** 料理に関連付けた投稿と、候補の投稿。関連付けた投稿は、1 ページ目に全件が入る */
export function useItemPosts(item: MenuItem) {
	const { store } = useStore();
	return useInfiniteQuery({
		queryKey: keyOf(store.id, item),
		initialPageParam: null as string | null,
		queryFn: ({ signal, pageParam }) =>
			apiFetch<ItemPosts>(pathOf(store.id, item.id), {
				signal,
				query: { limit: PAGE, ...(pageParam && { cursor: pageParam }) },
			}),
		getNextPageParam: (page) => page.candidates.nextCursor,
	});
}

const countsQuery = (storeId: string, item: MenuItem) => ({
	queryKey: [...keyOf(storeId, item), "counts"],
	queryFn: () => apiFetch<ItemPostCounts>(`${pathOf(storeId, item.id)}/counts`),
});
/** 料理の種類を変更すると残るものと、移るものの件数 */
export function useItemPostCounts(item: MenuItem) {
	const { store } = useStore();
	return useQuery(countsQuery(store.id, item));
}
/** 種類を変更して保存する直前の件数。確認できない場合は null */
export const readItemPostCounts = (
	client: QueryClient,
	storeId: string,
	item: MenuItem,
): Promise<ItemPostCounts | null> =>
	client.fetchQuery({ ...countsQuery(storeId, item), staleTime: 0 }).catch(() => null);
