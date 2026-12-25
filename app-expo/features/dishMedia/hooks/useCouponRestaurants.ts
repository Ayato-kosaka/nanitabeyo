import type { CouponRestaurants } from "@shared/contracts/coupons";
import { useMemo } from "react";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { type CouponSummary, couponTeaser } from "@/features/booking/lib/coupon";
import { useBookingFormat } from "@/features/booking/lib/format";
import { useAPICall } from "@/hooks/useAPICall";

/** 店舗の ID → 特典の内容（「ビール1杯無料」など） */
export type StoreBenefits = ReadonlyMap<string, string>;
const NO_BENEFITS: StoreBenefits = new Map();

/**
 * #2197 一覧に並んだ店舗のうち、クーポンがある店舗と、その特典の内容。
 *
 * 【設計】並びが決まった後に問い合わせる。クーポンの有無を検索と並び順に使わないため。
 * 1 店舗につき先頭の 1 件だけを使う。取得できなければ、どの店舗にも表示しない。
 */
export function useCouponRestaurants(restaurantIds: readonly string[]): StoreBenefits {
	const { callBackend } = useAPICall();
	const format = useBookingFormat();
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
	return useMemo(() => {
		if (!data) return NO_BENEFITS;
		const benefits = new Map<string, string>();
		for (const item of data.items as readonly ({ restaurantId: string } & CouponSummary)[]) {
			const benefit = benefits.has(item.restaurantId) ? null : couponTeaser(item, format);
			if (benefit) benefits.set(item.restaurantId, benefit);
		}
		return benefits;
	}, [data, format]);
}
