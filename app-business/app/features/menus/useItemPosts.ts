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

/** 料理に関連付けた投稿の件数。画面で読み込めていない場合は取得し直し、取得できない場合は null */
export async function countLinkedPosts(client: QueryClient, storeId: string, item: MenuItem): Promise<number | null> {
	const known = client.getQueryData<InfiniteData<ItemPosts>>(keyOf(storeId, item))?.pages[0];
	if (known) return known.linked.length;
	return fetchPosts(storeId, item.id, { limit: 1 }).then(
		({ linked }) => linked.length,
		() => null,
	);
}
/**
 * 料理の種類を変更した後に、変更前の種類に残った投稿の件数。関連付けた投稿の、保存の前（linkedBefore）と後の件数の差とする。
 * keptPostCount は、保存の結果に含まれる件数（店舗が関連付けた投稿のうち、移せなかったもの）。確認できない場合は null
 */
export async function countLeftPosts(
	storeId: string,
	itemId: string,
	linkedBefore: number | null,
	keptPostCount: number,
): Promise<number | null> {
	if (linkedBefore === 0) return keptPostCount;
	if (linkedBefore === null) return null;
	return fetchPosts(storeId, itemId, { limit: 1 }).then(
		({ linked }) => Math.max(keptPostCount, linkedBefore - linked.length),
		() => null,
	);
}
