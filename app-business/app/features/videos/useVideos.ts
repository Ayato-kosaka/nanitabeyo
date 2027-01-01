import type { GuestPostPage, VideoList } from "@shared/contracts/storeVideos";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, storePath } from "../../lib/api";
import { useStore } from "../../lib/store";
import { useWrite } from "../photos/useWrite";

export function useVideos() {
	const { store } = useStore();
	const client = useQueryClient();
	const { write, isBusy } = useWrite();
	const listKey = ["videos", store.id, "list"];
	const query = useQuery({
		queryKey: listKey,
		queryFn: ({ signal }) => apiFetch<VideoList>(storePath(store.id, "/videos"), { signal }),
	});
	/** 掲載の状態が変わると «お客様の投稿» の一覧も変わるので、両方を読み直す */
	const send = async <T = void>(...args: Parameters<typeof write>) => {
		const result = await write<T>(...args);
		if (result.ok) await client.invalidateQueries({ queryKey: ["videos", store.id] });
		return result;
	};
	/** 店舗が追加した投稿の一覧にあるか（send の後に読み直した一覧で調べる）。お客様が先に登録した投稿は、一覧に入らない */
	const isListed = (id: string) =>
		client.getQueryData<VideoList>(listKey)?.videos.some((video) => video.id === id) ?? true;
	return { ...query, send, isBusy, isListed };
}
export type Videos = ReturnType<typeof useVideos>;

export function useGuestPosts() {
	const { store } = useStore();
	return useInfiniteQuery({
		queryKey: ["videos", store.id, "guest-posts"],
		initialPageParam: null as string | null,
		queryFn: ({ signal, pageParam }) =>
			apiFetch<GuestPostPage>(storePath(store.id, "/videos/guest-posts"), {
				signal,
				query: { limit: 24, ...(pageParam && { cursor: pageParam }) },
			}),
		getNextPageParam: (page) => page.nextCursor,
	});
}
