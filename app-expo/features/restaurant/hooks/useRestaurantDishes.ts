import type { RestaurantDishes } from "@shared/contracts/dishes";
import { useEffect, useRef } from "react";
import { type Loaded, useLoad } from "@/features/booking/hooks/useLoad";
import { useAPICall } from "@/hooks/useAPICall";
import { useLocale } from "@/hooks/useLocale";
import { useDishMediaEntriesStore } from "@/stores/useDishMediaEntriesStore";

/**
 * #2404 「この店の料理」（`GET v1/restaurants/:id/dishes`）。並び順・表紙・絞り込みは、応答の値をそのまま使う。
 *
 * 【設計】再生画面で投稿を削除・ブロックした場合は取得し直す。この一覧は投稿を写して持つため、
 * 取得し直さないと、ブロックした利用者の写真が残る。
 */
export function useRestaurantDishes(restaurantId: string): Loaded<RestaurantDishes> {
	const { callBackend } = useAPICall();
	const { locale } = useLocale();
	const lang = locale.split("-")[0];
	const dishes = useLoad(`${restaurantId}|${lang}`, (signal) =>
		callBackend<{ lang?: string }, RestaurantDishes>(`v1/restaurants/${encodeURIComponent(restaurantId)}/dishes`, {
			method: "GET",
			requestPayload: { lang },
			signal,
		}),
	);

	const { reload } = dishes;
	const deletedIds = useDishMediaEntriesStore((state) => state.deletedIds);
	const seen = useRef(deletedIds);
	useEffect(() => {
		if (seen.current === deletedIds) return;
		seen.current = deletedIds;
		reload();
	}, [deletedIds, reload]);
	return dishes;
}
