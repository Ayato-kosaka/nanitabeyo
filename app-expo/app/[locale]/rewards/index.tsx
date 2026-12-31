import { router } from "expo-router";
import React from "react";
import { useMyDishesFilterStore } from "@/features/myDishes/stores/useMyDishesFilterStore";
import { MyPostRewardsView, type RewardsPage } from "@/features/rewards/components/MyPostRewardsView";
import { RewardsFrame, RewardsLoaded } from "@/features/rewards/components/RewardsFrame";
import { useMyPostRewards } from "@/features/rewards/hooks/useMyPostRewards";
import { useHaptics } from "@/hooks/useHaptics";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

const PAGES = {
	supports: "/[locale]/rewards/supports",
	payouts: "/[locale]/rewards/payouts",
	"payout-account": "/[locale]/rewards/payout-account",
	how: "/[locale]/rewards/how",
} as const satisfies Record<RewardsPage, string>;

/** #2280 投稿の報酬。マイページから開く */
export default function RewardsScreen() {
	const { locale } = useLocale();
	return (
		<RewardsFrame
			title={i18n.t("Rewards.title")}
			parent={{ pathname: "/[locale]/(tabs)/profile", params: { locale } }}
			testID="rewards-screen">
			{(userId) => <Rewards userId={userId} />}
		</RewardsFrame>
	);
}

function Rewards({ userId }: { userId: string }) {
	const { locale } = useLocale();
	const { lightImpact } = useHaptics();
	const { posts, loadMore, isLoadingMore, ...loaded } = useMyPostRewards(userId);
	return (
		<RewardsLoaded loaded={loaded} testID="rewards">
			{(rewards) => (
				<MyPostRewardsView
					rewards={rewards}
					posts={posts}
					isLoadingMore={isLoadingMore}
					onLoadMore={() => void loadMore()}
					onRefresh={loaded.reload}
					onOpen={(page) => {
						lightImpact();
						router.push({ pathname: PAGES[page], params: { locale } });
					}}
					onOpenPost={(dishMediaId) =>
						router.push({ pathname: "/[locale]/rewards/[dishMediaId]", params: { locale, dishMediaId } })
					}
					onFindStores={() => {
						// 絞り込みで報酬の表示を消していると、移った先の地図に報酬のある店舗が 1 件も出ない
						useMyDishesFilterStore.getState().patch({ showsRewards: true });
						router.push({ pathname: "/[locale]/(tabs)/my-dishes", params: { locale, view: "map" } });
					}}
				/>
			)}
		</RewardsLoaded>
	);
}
