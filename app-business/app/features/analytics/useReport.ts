import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { apiFetch, storePath, type ApiRequest } from "../../lib/api";
import { useStore } from "../../lib/store";

/** 分析の 1 枚を読む。期間を替えている間は、前の数字を薄くして残す（画面が毎回空になると、比べられない） */
export function useReport<T>(name: string, query: ApiRequest["query"], isEnabled = true) {
	const { store } = useStore();
	return useQuery({
		queryKey: ["analytics", store.id, name, query],
		queryFn: ({ signal }) => apiFetch<T>(storePath(store.id, `/analytics/${name}`), { query, signal }),
		enabled: isEnabled,
		placeholderData: keepPreviousData,
		networkMode: "always",
	});
}
