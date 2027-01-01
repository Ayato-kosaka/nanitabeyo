import type { StoreReportList, Voice, VoiceCommentPage, VoicePage, VoiceSummary } from "@shared/contracts/voices";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { toServiceTime } from "@shared/domain/serviceDate";
import { useEffect, useRef, useState } from "react";
import type { StorePage } from "@shared/contracts/stores";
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
const commentsKey = (storeId: string) => ["voice-comments", storeId] as const;
/** 口コミに付いたお客様のコメントと、店舗の返信。古い順 */
export function useVoiceComments(reviewId: string, isEnabled: boolean) {
	const { store } = useStore();
	return useInfiniteQuery({
		queryKey: [...commentsKey(store.id), reviewId],
		enabled: isEnabled,
		initialPageParam: null as string | null,
		queryFn: ({ signal, pageParam }) =>
			apiFetch<VoiceCommentPage>(storePath(store.id, `/voices/review/${reviewId}/comments`), {
				signal,
				query: { limit: 20, ...(pageParam && { cursor: pageParam }) },
			}),
		getNextPageParam: (page) => page.nextCursor,
	});
}
/** 要素が画面に近づいたか。一度近づいた後は true のまま変わらない */
export function useIsNear<T extends Element>() {
	const ref = useRef<T>(null);
	const [isNear, setIsNear] = useState(false);
	useEffect(() => {
		if (isNear || !ref.current) return;
		const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && setIsNear(true), {
			rootMargin: "200px",
		});
		observer.observe(ref.current);
		return () => observer.disconnect();
	}, [isNear]);
	return { ref, isNear };
}

/**
 * 店舗の返信を、お客様に表示しているか。
 * page_hidden: 店舗ページが非公開／preparing: 返信の表示を始める前／hidden: 表示していないが、理由を確認できない／
 * unknown: 返信が 1 件も無く、応答から判断できない
 */
export type ReplyVisibility = "shown" | "page_hidden" | "preparing" | "hidden" | "unknown";
export function replyVisibilityOf(
	page: Pick<StorePage, "isPublished"> | undefined,
	voices: readonly Pick<Voice, "reply">[],
): ReplyVisibility {
	if (page && !page.isPublished) return "page_hidden";
	const reply = voices.find((voice) => voice.reply !== null)?.reply;
	if (!reply) return "unknown";
	if (reply.isPublished) return "shown";
	return page ? "preparing" : "hidden";
}

export function useVoiceActions() {
	const { store } = useStore();
	const client = useQueryClient();
	const { write, isBusy } = useWrite();
	const send = async <T = void>(...args: Parameters<typeof write>) => {
		const result = await write<T>(...args);
		await Promise.all([
			client.invalidateQueries({ queryKey: ["voices", store.id] }),
			client.invalidateQueries({ queryKey: commentsKey(store.id) }),
		]);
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
