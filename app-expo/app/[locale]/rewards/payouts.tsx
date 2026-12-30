import React from "react";
import { PayoutsView } from "@/features/rewards/components/PayoutsView";
import { RewardsFrame, RewardsLoaded } from "@/features/rewards/components/RewardsFrame";
import { useFocusedLoad } from "@/features/rewards/hooks/useFocusedLoad";
import { useRewardsApi } from "@/features/rewards/hooks/useRewardsApi";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

/** #2280 振込の履歴 */
export default function RewardPayoutsScreen() {
	const { locale } = useLocale();
	return (
		<RewardsFrame
			title={i18n.t("Rewards.history")}
			parent={{ pathname: "/[locale]/rewards", params: { locale } }}
			testID="reward-payouts-screen">
			{(userId) => <Payouts userId={userId} />}
		</RewardsFrame>
	);
}

function Payouts({ userId }: { userId: string }) {
	const api = useRewardsApi();
	const loaded = useFocusedLoad(`reward-payouts:${userId}`, (signal) => api.payouts(signal));
	return (
		<RewardsLoaded loaded={loaded} testID="reward-payouts">
			{(payouts) => <PayoutsView payouts={payouts} />}
		</RewardsLoaded>
	);
}
