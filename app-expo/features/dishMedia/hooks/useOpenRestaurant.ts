import { router } from "expo-router";
import { useCallback } from "react";
import { useHaptics } from "@/hooks/useHaptics";
import { useLocale } from "@/hooks/useLocale";
import { useLogger } from "@/hooks/useLogger";

/**
 * #1264 【設計】投稿のカードから店舗詳細を開く。
 *
 * 検索結果まで来た 15,936 人のうち、店舗詳細へ到達したのは 21 人（0.13%）だった（本番 90 日の実測）。
 * 評価の表示も «食べた» の記録も店舗詳細の側にあるため、到達できる手段をカードに残す。
 * `restaurant_view_clicked` は、この導線が使われているかを確かめる唯一の記録である。
 *
 * #2234 特典の行から開く場合はクーポンの ID を渡す。店舗詳細は、そのクーポンを選んだ一覧を開いた状態で始まる。
 */
export function useOpenRestaurant(restaurant: { id: string; name: string }, dishMediaId: string) {
	const { lightImpact } = useHaptics();
	const { logFrontendEvent } = useLogger();
	const { locale } = useLocale();
	const { id, name } = restaurant;

	return useCallback(
		(couponId?: string) => {
			lightImpact();
			logFrontendEvent({
				event_name: "restaurant_view_clicked",
				error_level: "log",
				payload: { restaurantId: id, restaurantName: name, fromDishMediaId: dishMediaId, couponId },
			});
			router.push({
				pathname: "/[locale]/restaurant/[restaurantId]",
				// #2194 どの投稿を見て来たか。店舗詳細から予約まで引き継ぎ、店舗の分析で投稿ごとの組数になる
				params: { locale, restaurantId: id, post: dishMediaId, coupon: couponId },
			});
		},
		[lightImpact, logFrontendEvent, locale, id, name, dishMediaId],
	);
}
