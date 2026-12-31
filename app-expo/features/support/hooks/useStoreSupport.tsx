import React, { type ReactNode } from "react";
import type { RestaurantDetailSlots } from "@/features/restaurant/slots";
import { useRestaurantRewardState } from "@/features/rewards/hooks/useRewards";
import { StoreRewardLine, StoreSupportRow } from "@/features/support/components/StoreSupportRows";
import { useSupportSheet } from "@/features/support/hooks/useSupportSheet";

/**
 * 店舗詳細に加える、報酬と応援の区画。
 *
 * - 報酬のある店舗: 店舗名の下の 1 行。応援の操作は、押した先のシートにある
 * - 報酬の無い店舗: 店舗情報の末尾の行。報酬が無いことを応答で確かめてから出す（応答が無ければ、何も出さない）
 */
export function useStoreSupport(
	restaurantId: string,
	/** 読み込むまでは undefined。行は店舗の情報と一緒に描くため、押せる時点では必ずある */
	restaurantName: string | undefined,
): {
	slots: Pick<RestaurantDetailSlots, "reward" | "support">;
	sheet: ReactNode;
} {
	const { reward, isLoaded } = useRestaurantRewardState(restaurantId);
	const { support, explain, sheet } = useSupportSheet();
	const store = { id: restaurantId, name: restaurantName ?? "" };
	return {
		slots: {
			reward: reward ? <StoreRewardLine reward={reward} onPress={() => explain(store, reward)} /> : null,
			support: isLoaded && !reward && support ? <StoreSupportRow onPress={() => support(store)} /> : null,
		},
		sheet,
	};
}
