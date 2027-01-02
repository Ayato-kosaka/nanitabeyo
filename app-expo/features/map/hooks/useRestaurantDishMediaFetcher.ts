import { useCallback } from "react";
import { asApiList } from "@/lib/apiList";

import { loadIncludesSponsored } from "@/features/settings/sponsoredPostsStore";
import { useAPICall } from "@/hooks/useAPICall";
import type { QueryRestaurantDishMediaDto } from "@shared/api/v1/dto";
import type { QueryRestaurantDishMediaResponse } from "@shared/api/v1/res";

/**
 * 🍽 店舗の料理メディア（`GET v1/restaurants/:id/dish-media`）を
 * `useDishMediaEntriesStore` のページネーション API へ渡す形で引く fetcher。
 *
 * 店舗詳細の料理から開く再生画面（`app/[locale]/restaurant/[restaurantId]/feed.tsx`）が使う。
 * 再生画面はルートなので **URL 直リンク / リロードで単独で着地しうる**。初回の読み込みは再生画面が行う。
 * 店舗詳細の一覧は `GET v1/restaurants/:id/dishes` を使うため、ここを通らない（#2404）。
 *
 * 返り値は `useCallback` で restaurantId ごとに安定する（`fetchInitialByKey` の依存に置ける）。
 */
export function useRestaurantDishMediaFetcher(restaurantId: string) {
	const { callBackend } = useAPICall();

	return useCallback(
		async ({ cursor }: { cursor?: string | null }) => {
			const includesSponsored = await loadIncludesSponsored();
			for (let next = cursor; ; ) {
				const response = await callBackend<QueryRestaurantDishMediaDto, QueryRestaurantDishMediaResponse>(
					`v1/restaurants/${restaurantId}/dish-media`,
					{
						method: "GET",
						requestPayload: next ? { cursor: next } : {},
					},
				);
				const all = asApiList(response.data);
				// #2280 設定「広告を含む」がオフなら «PR» の投稿を除く。ページのすべてが除かれたら、続きを読む
				const data = includesSponsored ? all : all.filter((entry) => !entry.dish_media.sponsorship);
				next = response.nextCursor;
				if (data.length > 0 || all.length === 0 || !next) return { data, nextCursor: next };
			}
		},
		[callBackend, restaurantId],
	);
}
