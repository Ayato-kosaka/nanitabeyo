import type { PublicCouponList } from "@shared/contracts/coupons";
import type { PublicNews, PublicPhotos, PublicVideo } from "@shared/contracts/menus";
import type { QueryDishMediaByIdsDto } from "@shared/api/v1/dto";
import type { QueryDishMediaByIdsResponse } from "@shared/api/v1/res";
import { useMemo } from "react";
import { useLoad } from "@/features/booking/hooks/useLoad";
import type { PublicMenus } from "@/features/restaurant/lib/menuView";
import { useAPICall } from "@/hooks/useAPICall";
import { useLocale } from "@/hooks/useLocale";

/** 店のページに出す «お店の動画» の数。多いと、開いた瞬間の通信が増える */
export const STORE_VIDEO_LIMIT = 10;

/** 店が自分で出しているもの（メニュー・写真・お知らせ・動画・クーポン）を API から読む */
export function useStorePageApi() {
	const { callBackend } = useAPICall();
	const { locale } = useLocale();
	return useMemo(() => {
		const lang = locale.split("-")[0];
		const get = <R>(id: string, part: string, signal?: AbortSignal) =>
			callBackend<Record<string, unknown>, R>(`v1/restaurants/${encodeURIComponent(id)}/${part}`, {
				method: "GET",
				requestPayload: { lang },
				signal,
				// アプリが API より先に配られている間は 404 になる
				expectedStatuses: [404],
			});
		return {
			menus: (id: string, signal?: AbortSignal) => get<PublicMenus>(id, "menus", signal),
			photos: (id: string, signal?: AbortSignal) => get<PublicPhotos>(id, "photos", signal),
			news: (id: string, signal?: AbortSignal) => get<PublicNews[]>(id, "news", signal),
			coupons: async (id: string, signal?: AbortSignal) => (await get<PublicCouponList>(id, "coupons", signal)).items,
			/** 店が選んだ順のまま、投稿の中身を付けて返す */
			videos: async (id: string, signal?: AbortSignal) => {
				const chosen = (await get<PublicVideo[]>(id, "videos", signal)).slice(0, STORE_VIDEO_LIMIT);
				if (chosen.length === 0) return [];
				const { items } = await callBackend<QueryDishMediaByIdsDto, QueryDishMediaByIdsResponse>("v1/dish-media", {
					method: "GET",
					requestPayload: { ids: chosen.map(({ dishMediaId }) => dishMediaId) },
					signal,
				});
				return chosen.flatMap(({ dishMediaId }) => items.find(({ dish_media }) => dish_media.id === dishMediaId) ?? []);
			},
		};
	}, [callBackend, locale]);
}

/**
 * 店が使い始めている店でだけ読む。`restaurantId` が null なら 1 つも問い合わせない
 * （ほとんどの店はこちら。これまでの速さを変えない）。
 * どれかが取れなくても、その区画が出ないだけで、店のページは成り立つ。
 */
export function useStorePage(restaurantId: string | null) {
	const api = useStorePageApi();
	const menus = useLoad(restaurantId, (signal) => api.menus(restaurantId!, signal));
	const photos = useLoad(restaurantId, (signal) => api.photos(restaurantId!, signal));
	const news = useLoad(restaurantId, (signal) => api.news(restaurantId!, signal));
	const videos = useLoad(restaurantId, (signal) => api.videos(restaurantId!, signal));
	const coupons = useLoad(restaurantId, (signal) => api.coupons(restaurantId!, signal));
	return {
		menus: menus.data,
		photos: photos.data,
		news: news.data,
		videos: videos.data,
		coupons: coupons.data,
	};
}
export type StoreVideo = NonNullable<ReturnType<typeof useStorePage>["videos"]>[number];
