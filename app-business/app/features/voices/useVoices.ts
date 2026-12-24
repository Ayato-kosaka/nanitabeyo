import type { StoreReportList, VoicePage, VoiceSummary } from "@shared/contracts/voices";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { toServiceTime } from "@shared/domain/serviceDate";
import { apiFetch, storePath } from "../../lib/api";
import { useLocale } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDateShort } from "../../lib/time";
import { useWrite } from "../photos/useWrite";

export const VOICE_FILTERS = ["all", "unanswered", "low", "post"] as const;
export type VoiceFilter = (typeof VOICE_FILTERS)[number];
const QUERY: Readonly<Record<VoiceFilter, Record<string, string>>> = {
	all: {},
	unanswered: { unanswered: "true" },
	low: { maxRating: "3" },
	post: { kind: "post" },
};

export function useVoiceSummary() {
	const { store } = useStore();
	return useQuery({
		queryKey: ["voices", store.id, "summary"],
		queryFn: ({ signal }) => apiFetch<VoiceSummary>(storePath(store.id, "/voices/summary"), { signal }),
	});
}
export function useVoices(filter: VoiceFilter) {
	const { store } = useStore();
	return useInfiniteQuery({
		queryKey: ["voices", store.id, "list", filter],
		initialPageParam: null as string | null,
		queryFn: ({ signal, pageParam }) =>
			apiFetch<VoicePage>(storePath(store.id, "/voices"), {
				signal,
				query: { limit: 20, ...QUERY[filter], ...(pageParam && { cursor: pageParam }) },
			}),
		getNextPageParam: (page) => page.nextCursor,
	});
}
export function useReports() {
	const { store } = useStore();
	return useQuery({
		queryKey: ["voices", store.id, "reports"],
		queryFn: ({ signal }) => apiFetch<StoreReportList>(storePath(store.id, "/voices/reports"), { signal }),
	});
}
export function useVoiceActions() {
	const { store } = useStore();
	const client = useQueryClient();
	const { write, isBusy } = useWrite();
	const send = async <T = void>(...args: Parameters<typeof write>) => {
		const result = await write<T>(...args);
		await client.invalidateQueries({ queryKey: ["voices", store.id] });
		return result;
	};
	return { send, isBusy };
}
/** 店の時刻での日付 */
export function useDay(): (ms: number) => string {
	const { store } = useStore();
	const locale = useLocale();
	return (ms) => formatDateShort(toServiceTime(new Date(ms), store.timeZone, 24).serviceDate, locale);
}
