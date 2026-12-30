import type {
	MyPostRewards,
	PayoutAccountRegistration,
	PayoutAccountStatus,
	PostedStoreSupports,
	PostRewardDetail,
	PostRewardList,
	RestaurantReward,
	RewardPayoutList,
	RewardRules,
	RewardStoreList,
	RewardSummary,
} from "@shared/contracts/rewards";
import { useMemo } from "react";
import { useAPICall, type ApiError } from "@/hooks/useAPICall";
import i18n from "@/lib/i18n";

type Area = { lat: number; lng: number; radius: number };
const MINE = "v1/users/me/post-rewards";
const ACCOUNT = "v1/users/me/payout-account";
/** 既存の画面に添える報酬の表示だけで使う。未対応のサーバーでは表示が無いだけで済むため、エラーとして記録しない */
const OPTIONAL = [404];

/** 報酬の API（shared/contracts/rewards.ts）を呼ぶ所 */
export function useRewardsApi() {
	const { callBackend } = useAPICall();
	return useMemo(() => {
		const get = <R>(
			endpoint: string,
			signal?: AbortSignal,
			requestPayload: Record<string, unknown> = {},
			expectedStatuses: readonly number[] = [],
		) => callBackend<Record<string, unknown>, R>(endpoint, { method: "GET", requestPayload, signal, expectedStatuses });
		return {
			stores: (area: Area | null, signal?: AbortSignal) =>
				get<RewardStoreList>(
					"v1/reward-stores",
					signal,
					area ? { lat: area.lat, lng: area.lng, radius: area.radius } : {},
					OPTIONAL,
				),
			ofRestaurant: (restaurantId: string, signal?: AbortSignal) =>
				get<RestaurantReward>(`v1/restaurants/${restaurantId}/reward`, signal, {}, OPTIONAL),
			summary: (signal?: AbortSignal) => get<RewardSummary>(`${MINE}/summary`, signal, {}, OPTIONAL),
			mine: (signal?: AbortSignal) => get<MyPostRewards>(MINE, signal),
			morePosts: (cursor: string) => get<PostRewardList>(`${MINE}/posts`, undefined, { cursor }),
			ofPost: (dishMediaId: string, signal?: AbortSignal) =>
				get<PostRewardDetail>(`${MINE}/posts/${encodeURIComponent(dishMediaId)}`, signal),
			supports: (month: string, signal?: AbortSignal) =>
				get<PostedStoreSupports>(`${MINE}/supports`, signal, { month }),
			rules: (signal?: AbortSignal) => get<RewardRules>("v1/reward-rules", signal),
			payouts: (signal?: AbortSignal) => get<RewardPayoutList>(`${MINE}/payouts`, signal),
			payoutAccount: (signal?: AbortSignal) => get<PayoutAccountStatus>(ACCOUNT, signal),
			startPayoutRegistration: () =>
				callBackend<Record<string, unknown>, PayoutAccountRegistration>(`${ACCOUNT}/registrations`, {
					method: "POST",
					requestPayload: {},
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
