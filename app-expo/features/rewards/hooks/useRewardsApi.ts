import { REWARD_TERMS_VERSION, type MyRewards, type OpenCampaignList } from "@shared/contracts/ads";
import type { RestaurantReward, RewardStoreList } from "@shared/contracts/rewards";
import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@/contexts/AuthProvider";
import { useAPICall, type ApiError } from "@/hooks/useAPICall";
import { isGuestUser } from "@/lib/authGuest";
import i18n from "@/lib/i18n";

type Area = { lat: number; lng: number; radius: number };

/** 報酬の API（shared/contracts/rewards.ts・ads.ts）を呼ぶ所 */
export function useRewardsApi() {
	const { callBackend } = useAPICall();
	return useMemo(() => {
		const get = <R>(endpoint: string, signal?: AbortSignal, requestPayload: Partial<Area> = {}) =>
			callBackend<Partial<Area>, R>(endpoint, {
				method: "GET",
				requestPayload,
				signal,
				// 報酬の API に未対応のサーバーは 404 を返す。報酬を表示しないだけで済むため、エラーとして記録しない
				expectedStatuses: [404],
			});
		return {
			mine: (signal?: AbortSignal) => get<MyRewards>("v1/users/me/rewards", signal),
			open: (signal?: AbortSignal) => get<OpenCampaignList>("v1/post-campaigns", signal),
			stores: (area: Area | null, signal?: AbortSignal) =>
				get<RewardStoreList>(
					"v1/reward-stores",
					signal,
					area ? { lat: area.lat, lng: area.lng, radius: area.radius } : {},
				),
			ofRestaurant: (restaurantId: string, signal?: AbortSignal) =>
				get<RestaurantReward>(`v1/restaurants/${restaurantId}/reward`, signal),
			register: () =>
				callBackend<Record<string, unknown>, MyRewards>("v1/users/me/reward-account", {
					method: "POST",
					requestPayload: { isAdult: true, residentCountry: "JP", termsVersion: REWARD_TERMS_VERSION },
				}),
		};
	}, [callBackend]);
}

export function rewardsProblem(error: unknown): string {
	const { code, status }: Partial<ApiError> = typeof error === "object" && error !== null ? error : {};
	if (code === "network_error") return i18n.t("Booking.errorOffline");
	if (status !== undefined && status >= 500) return i18n.t("Booking.errorServer");
	return i18n.t("Rewards.failed");
}

/** 1 回の起動で 1 人 1 回だけ問い合わせる */
let known: { userId: string; isAvailable: boolean } | null = null;

/** マイページに «投稿の募集と報酬» の行を出すか。募集も登録も報酬も無い人には出さない */
export function useHasRewards(): boolean {
	const { user } = useAuth();
	const api = useRewardsApi();
	const userId = user && !isGuestUser(user) ? user.id : null;
	const [, setRound] = useState(0);
	useEffect(() => {
		if (!userId || known?.userId === userId) return;
		known = { userId, isAvailable: false };
		api
			.mine()
			.then(({ isAvailable }) => {
				if (known?.userId !== userId) return;
				known = { userId, isAvailable };
				setRound((count) => count + 1);
			})
			.catch(() => {
				// 行を出さないのみ。次にマイページを開いたときに問い合わせ直す
				if (known?.userId === userId) known = null;
			});
	}, [api, userId]);
	return userId !== null && known?.userId === userId && known.isAvailable;
}
