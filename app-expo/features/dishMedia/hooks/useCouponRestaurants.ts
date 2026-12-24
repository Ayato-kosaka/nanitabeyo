import type { CouponRestaurants } from "@shared/contracts/coupons";
import { useMemo } from "react";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useAPICall } from "@/hooks/useAPICall";

export type CouponTitles = ReadonlyMap<string, string>;
const NO_COUPONS: CouponTitles = new Map();

/**
 * #2197 一覧に並んだ店のうち、クーポンがある店（店の ID → クーポンの名前）。
 *
 * 【設計】並びが決まった後に問い合わせる。クーポンの有無を検索と並び順に使わないため。
 * 取れなければ、どの店にも表示しない。
 */
export function useCouponRestaurants(restaurantIds: readonly string[]): CouponTitles {
	const { callBackend } = useAPICall();
	const ids = [...new Set(restaurantIds)].sort().join(",");
	const { data } = useLoad(ids || null, (signal) =>
		callBackend<{ ids: string }, CouponRestaurants>("v1/coupons/restaurants", {
			method: "GET",
			requestPayload: { ids },
			signal,
			// アプリが API より先に配られている間は 404 になる
			expectedStatuses: [404, 429],
		}),
	);
	return useMemo(
		() => (data ? new Map(data.items.map(({ restaurantId, title }) => [restaurantId, title])) : NO_COUPONS),
		[data],
	);
}
