import type { NewsList } from "@shared/contracts/storeNews";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, storePath } from "../../lib/api";
import { useStore } from "../../lib/store";
import { useWrite } from "../photos/useWrite";

export function useNews() {
	const { store } = useStore();
	const client = useQueryClient();
	const { write, isBusy } = useWrite();
	const query = useQuery({
		queryKey: ["news", store.id],
		queryFn: ({ signal }) => apiFetch<NewsList>(storePath(store.id, "/news"), { signal }),
	});
	const send = async (...args: Parameters<typeof write>) => {
		const result = await write(...args);
		await client.invalidateQueries({ queryKey: ["news", store.id] });
		return result;
	};
	return { ...query, send, isBusy };
}
export type News = ReturnType<typeof useNews>;
