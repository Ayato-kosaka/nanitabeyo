import { useLocalSearchParams } from "expo-router";
import React from "react";
import { PostRewardDetailView } from "@/features/rewards/components/PostRewardDetailView";
import { RewardsFrame, RewardsLoaded } from "@/features/rewards/components/RewardsFrame";
import { useFocusedLoad } from "@/features/rewards/hooks/useFocusedLoad";
import { useRewardsApi } from "@/features/rewards/hooks/useRewardsApi";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

/** #2280 投稿 1 件の報酬の内訳 */
export default function PostRewardScreen() {
	const { locale } = useLocale();
	const { dishMediaId } = useLocalSearchParams<{ dishMediaId: string }>();
	return (
		<RewardsFrame
			title={i18n.t("Rewards.detailTitle")}
			parent={{ pathname: "/[locale]/rewards", params: { locale } }}
			testID="reward-detail-screen">
			{(userId) => <Detail key={dishMediaId} userId={userId} dishMediaId={dishMediaId} />}
		</RewardsFrame>
	);
}

function Detail({ userId, dishMediaId }: { userId: string; dishMediaId: string }) {
	const api = useRewardsApi();
	const loaded = useFocusedLoad(`post-reward:${userId}:${dishMediaId}`, (signal) => api.ofPost(dishMediaId, signal));
	return (
		<RewardsLoaded loaded={loaded} testID="reward-detail">
			{(detail) => <PostRewardDetailView detail={detail} />}
		</RewardsLoaded>
	);
}
