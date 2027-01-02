import type { DishCardMedia } from "@shared/contracts/dishes";
import type { GuestDish } from "@shared/domain/dishCards";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Loaded, useLoad } from "@/features/booking/hooks/useLoad";
import { mapReviewsKey } from "@/features/map/constants";
import { useAPICall } from "@/hooks/useAPICall";
import { useLocale } from "@/hooks/useLocale";
import { useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";

/** 写真・動画・投稿 1 件ごとの、料理名・価格・出所。価格は、店舗が登録した写真・動画だけに付く */
export type MediaFacts = Pick<DishCardMedia["items"][number], "name" | "price" | "origin">;
type Query = { lang: string; cursor?: string };

/**
 * #2404 「この店の料理」の 1 枚に含まれる写真・動画・投稿（`GET v1/restaurants/:id/dishes/:cardId/media`）。
 *
 * 【設計】投稿そのものは、ほかの再生画面と同じストアに置く。いいね・保存・コメント・ブロックの反映を共通にするため。
 * キーは、再生の記録（`source`）をこれまでの店舗の投稿と同じ接頭辞で集計できるように、`mapReviewsKey` から作る。
 */
export function useDishCardMedia(
	restaurantId: string,
	cardId: string,
): Omit<Loaded<DishCardMedia>, "data" | "isStale"> & {
	entriesKey: string;
	/** 店舗が登録した料理。登録の無い種類では null */
	dish: GuestDish | null;
	factsById: Readonly<Record<string, MediaFacts>>;
	/** 続きを読み込む。続きが無い場合と、読み込み中は何もしない */
	loadMore: () => void;
} {
	const { callBackend } = useAPICall();
	const { locale } = useLocale();
	const lang = locale.split("-")[0];
	const entriesKey = useMemo(() => `${mapReviewsKey(restaurantId)}-${cardId}`, [restaurantId, cardId]);
	const [factsById, setFactsById] = useState<Record<string, MediaFacts>>({});
	const cursor = useRef<string | null>(null);
	const isLoadingMore = useRef(false);

	const loadPage = useCallback(
		async (from: string | null, signal?: AbortSignal): Promise<DishCardMedia> => {
			const page = await callBackend<Query, DishCardMedia>(
				`v1/restaurants/${encodeURIComponent(restaurantId)}/dishes/${encodeURIComponent(cardId)}/media`,
				{
					method: "GET",
					requestPayload: { lang, ...(from ? { cursor: from } : {}) },
					signal,
					// 掲載が終わった料理の URL を開いた場合
					expectedStatuses: [404],
				},
			);
			const { items } = page;
			const ids = items.map(({ entry }) => String(entry.dish_media.id));
			setFactsById((before) => ({
				...before,
				...Object.fromEntries(items.map(({ name, price, origin }, index) => [ids[index], { name, price, origin }])),
			}));
			const { upsertDishMediaEntries, updateMediaIdsByKey } = useDishMediaEntriesStore.getState();
			upsertDishMediaEntries(items.map(({ entry }) => entry));
			updateMediaIdsByKey(entriesKey, (before) => [...new Set([...(from ? before : []), ...ids])]);
			cursor.current = page.nextCursor;
			return page;
		},
		[callBackend, restaurantId, cardId, lang, entriesKey],
	);

	const { data, error, isLoading, reload } = useLoad(`${entriesKey}|${lang}`, (signal) => loadPage(null, signal));
	const loadMore = useCallback(async () => {
		if (cursor.current === null || isLoadingMore.current) return;
		isLoadingMore.current = true;
		try {
			await loadPage(cursor.current);
		} catch {
			// 再生中の投稿は表示したままにする。もう一度末尾に近づいたときに読み込む（失敗は useAPICall が記録する）
		} finally {
			isLoadingMore.current = false;
		}
	}, [loadPage]);

	useEffect(() => () => useDishMediaEntriesStore.getState().clearByKey(entriesKey), [entriesKey]);
	return { entriesKey, dish: data?.dish ?? null, factsById, error, isLoading, reload, loadMore };
}
