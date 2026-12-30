import type { RewardOffer, RewardStore, RewardSummary } from "@shared/contracts/rewards";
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
		() =>
			isOn && data
				? // 店舗か報酬の項目が無い要素は、その要素だけを除く（1 件の不備で、地図のほかの店舗を失わない）
					asApiList(data.items).filter((item) => !!item?.restaurant && isRewardOpen(item.reward))
				: NO_STORES,
		[data, isOn],
	);
}

/**
 * 1 店舗の報酬と、応答を受け取ったか。
 *
 * 報酬の無い店舗・期間の終了後・取得できないときは、どれも reward が null になる。
 * 報酬が無いことを確かめてから何かを表示する場所だけが isLoaded を見る。
 */
export function useRestaurantRewardState(restaurantId: string | undefined): {
	reward: RewardOffer | null;
	isLoaded: boolean;
} {
	const api = useRewardsApi();
	const isOn = useRewardsEnabled() && restaurantId !== undefined;
	const { data, isStale } = useLoad(isOn ? `restaurant-reward:${restaurantId}` : null, (signal) =>
		api.ofRestaurant(restaurantId!, signal),
	);
	// 店舗が替わったあとに、前の店舗の報酬を出さない
	const current = isOn && !isStale ? data : null;
	return { reward: isRewardOpen(current?.reward) ? current.reward : null, isLoaded: !!current };
}

/** 1 店舗の報酬だけを使う場所のための短い形 */
export const useRestaurantReward = (restaurantId: string | undefined): RewardOffer | null =>
	useRestaurantRewardState(restaurantId).reward;

/**
 * マイページの «店舗を応援する» «投稿の報酬» に添える、現在の状態。
 *
 * @param userId ログインしている利用者。ログインしていない間は問い合わせない
 * @param isFocused マイページを表示しているか。応援や振込の画面から戻るたびに取り直す
 */
export function useRewardSummary(userId: string | null, isFocused: boolean): RewardSummary | null {
	const api = useRewardsApi();
	const key = useRewardsEnabled() && userId ? `reward-summary:${userId}` : null;
	const { data } = useLoad(isFocused ? key : null, async (signal) => ({ key, summary: await api.summary(signal) }));
	// 利用者が替わったあとに、前の利用者の額を出さない
	return key && data?.key === key ? data.summary : null;
}
