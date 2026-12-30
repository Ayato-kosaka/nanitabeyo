import React from "react";
import { RewardHowView } from "@/features/rewards/components/RewardHowView";
import { RewardsFrame, RewardsLoaded } from "@/features/rewards/components/RewardsFrame";
import { useFocusedLoad } from "@/features/rewards/hooks/useFocusedLoad";
import { useRewardsApi } from "@/features/rewards/hooks/useRewardsApi";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

/** #2280 報酬の計算の方法 */
export default function RewardHowScreen() {
	const { locale } = useLocale();
	return (
		<RewardsFrame
			title={i18n.t("Rewards.how")}
			parent={{ pathname: "/[locale]/rewards", params: { locale } }}
			testID="reward-how-screen">
			{() => <How />}
		</RewardsFrame>
	);
}

function How() {
	const api = useRewardsApi();
	const loaded = useFocusedLoad("reward-rules", (signal) => api.rules(signal));
	return (
		<RewardsLoaded loaded={loaded} testID="reward-how">
			{(rules) => <RewardHowView rules={rules} />}
		</RewardsLoaded>
	);
}
