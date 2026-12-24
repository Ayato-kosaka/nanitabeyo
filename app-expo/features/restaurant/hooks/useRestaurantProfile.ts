import { useEffect, useState } from "react";
import { useAPICall } from "@/hooks/useAPICall";
import { useLogger } from "@/hooks/useLogger";
import type { GetRestaurantProfileResponse } from "@shared/api/v1/res";

export type RestaurantProfileState = {
	/** 読み込み中と、取れなかったときは null */
	profile: GetRestaurantProfileResponse | null;
	/**
	 * 取れたか、取れないと決まったか。
	 * 下の主ボタンは電話の有無で変わるので、決まる前に出すと «押した瞬間に別のボタンになる»。
	 */
	isSettled: boolean;
};

const PENDING: RestaurantProfileState = { profile: null, isSettled: false };

/**
 * #2194 店の電話・SNS（`GET v1/restaurants/:id/profile`）。
 * 取得をこの画面側のフックに置く理由は `useRestaurantOpeningHours.ts` の冒頭と同じ。
 */
export function useRestaurantProfile(restaurantId: string | undefined): RestaurantProfileState {
	const { callBackend } = useAPICall();
	const { logFrontendEvent } = useLogger();
	const [state, setState] = useState<RestaurantProfileState>(PENDING);

	useEffect(() => {
		if (!restaurantId) return;
		let isCurrent = true;
		setState(PENDING);

		callBackend<Record<string, never>, GetRestaurantProfileResponse>(`v1/restaurants/${restaurantId}/profile`, {
			method: "GET",
			requestPayload: {},
			// アプリが API より先に配られている間は 404 になる。店が無い場合は `GET :id` の側が記録する
			expectedStatuses: [404],
		})
			.then((profile) => {
				if (isCurrent) setState({ profile, isSettled: true });
			})
			.catch((error) => {
				if (!isCurrent) return;
				// 無くても店のページは成り立つ。知らせずに欄を出さず、ログにだけ残す
				setState({ profile: null, isSettled: true });
				logFrontendEvent({
					event_name: "restaurant_profile_fetch_error",
					error_level: "warn",
					payload: { restaurant_id: restaurantId, error: error instanceof Error ? error.message : "Unknown" },
				});
			});

		return () => {
			isCurrent = false;
		};
	}, [callBackend, logFrontendEvent, restaurantId]);

	return state;
}
