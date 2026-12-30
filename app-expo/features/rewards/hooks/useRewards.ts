import type { RewardOffer, RewardStore } from "@shared/contracts/rewards";
import { useMemo, useSyncExternalStore } from "react";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useRewardsApi } from "@/features/rewards/hooks/useRewardsApi";
import { isRewardOpen } from "@/features/rewards/lib/format";
import { asApiList } from "@/lib/apiList";
import { getRemoteConfig, subscribeRemoteConfig } from "@/lib/remoteConfig";

const isPublished = () => getRemoteConfig().v1_rewards_enabled === "true";

/** 応援と報酬の表示を公開しているか。公開の切り替えは Remote Config の 1 つの値だけで行う */
export const useRewardsEnabled = (): boolean => useSyncExternalStore(subscribeRemoteConfig, isPublished, () => false);

const NO_STORES: RewardStore[] = [];

/**
 * 地図に重ねる、報酬のある店舗。
 *
 * 取得できないときは空のままとし、エラーを出さない（報酬の表示が無いだけで、地図は変わらずに使える）。
 *
 * @param area 「このエリアで再検索」で確定したエリア。地図を動かしただけでは取り直さない
 */
export function useRewardStores(
	isShown: boolean,
	area: { lat: number; lng: number; radius: number } | null,
): RewardStore[] {
	const api = useRewardsApi();
	const isOn = useRewardsEnabled() && isShown;
	const areaKey = area ? `${area.lat},${area.lng},${area.radius}` : "all";
	const { data } = useLoad(isOn ? `reward-stores:${areaKey}` : null, (signal) => api.stores(area, signal));
	return useMemo(
		() => (isOn && data ? asApiList(data.items).filter(({ reward }) => isRewardOpen(reward)) : NO_STORES),
		[data, isOn],
	);
}

/** 1 店舗の報酬。報酬の無い店舗・期間の終了後・取得できないときは null */
export function useRestaurantReward(restaurantId: string | undefined): RewardOffer | null {
	const api = useRewardsApi();
	const isOn = useRewardsEnabled() && restaurantId !== undefined;
	const { data, isStale } = useLoad(isOn ? `restaurant-reward:${restaurantId}` : null, (signal) =>
		api.ofRestaurant(restaurantId!, signal),
	);
	// 店舗が替わったあとに、前の店舗の報酬を出さない
	const reward = isOn && !isStale ? data?.reward : null;
	return reward && isRewardOpen(reward) ? reward : null;
}
