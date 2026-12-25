import { useEffect } from "react";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { isNotFound } from "@/features/booking/lib/problem";
import { useAPICall } from "@/hooks/useAPICall";
import { useLogger } from "@/hooks/useLogger";
import { toErrorLogMessage } from "@/lib/errorMessage";
import type { GetRestaurantProfileResponse } from "@shared/api/v1/res";

export type RestaurantProfileState = {
	/** 読み込み中と、取れなかったときは null */
	profile: GetRestaurantProfileResponse | null;
	/** 取れたか、取れないと決まったか */
	isSettled: boolean;
	/** 通信・サーバーの問題で取れなかった。API が未提供の場合（404）は含まない */
	hasFailed: boolean;
	reload: () => void;
};

/**
 * #2194 店舗の住所・電話・SNS（`GET v1/restaurants/:id/profile`）。
 * 取得をこの画面側のフックに置く理由は `useRestaurantOpeningHours.ts` の冒頭と同じ。
 *
 * #2235 【設計】予約・クーポン・メニューの有無も、この応答で決まる。取得できない場合は、理由を示して再試行できるようにする。
 */
export function useRestaurantProfile(restaurantId: string | undefined): RestaurantProfileState {
	const { callBackend } = useAPICall();
	const { logFrontendEvent } = useLogger();
	const { data, error, isStale, reload } = useLoad(restaurantId ?? null, (signal) =>
		callBackend<Record<string, never>, GetRestaurantProfileResponse>(`v1/restaurants/${restaurantId}/profile`, {
			method: "GET",
			requestPayload: {},
			signal,
			// アプリが API より先に配られている間は 404 になる。店が無い場合は `GET :id` の側が記録する
			expectedStatuses: [404],
		}),
	);
	useEffect(() => {
		if (error === null) return;
		logFrontendEvent({
			event_name: "restaurant_profile_fetch_error",
			error_level: "warn",
			payload: { restaurant_id: restaurantId, error: toErrorLogMessage(error) },
		});
	}, [error, logFrontendEvent, restaurantId]);

	const profile = isStale ? null : data;
	return {
		profile,
		isSettled: profile !== null || error !== null,
		hasFailed: error !== null && !isNotFound(error),
		reload,
	};
}
