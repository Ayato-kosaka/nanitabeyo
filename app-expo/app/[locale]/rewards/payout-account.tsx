import React, { useState } from "react";
import { useSnackbar } from "@/contexts/SnackbarProvider";
import { openPayment } from "@/features/booking/lib/openPayment";
import { PayoutAccountView } from "@/features/rewards/components/PayoutAccountView";
import { RewardsFrame, RewardsLoaded } from "@/features/rewards/components/RewardsFrame";
import { useFocusedLoad } from "@/features/rewards/hooks/useFocusedLoad";
import { rewardsProblem, useRewardsApi } from "@/features/rewards/hooks/useRewardsApi";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

/** #2280 振込先の登録 */
export default function PayoutAccountScreen() {
	const { locale } = useLocale();
	return (
		<RewardsFrame
			title={i18n.t("Rewards.account")}
			parent={{ pathname: "/[locale]/rewards", params: { locale } }}
			testID="payout-account-screen">
			{(userId) => <Account userId={userId} />}
		</RewardsFrame>
	);
}

function Account({ userId }: { userId: string }) {
	const api = useRewardsApi();
	const { showSnackbar } = useSnackbar();
	const loaded = useFocusedLoad(`payout-account:${userId}`, (signal) => api.payoutAccount(signal));
	const [isStarting, setIsStarting] = useState(false);
	const register = async () => {
		setIsStarting(true);
		try {
			const { url } = await api.startPayoutRegistration();
			await openPayment(url);
			// 登録のページを閉じたら、登録の結果を取り直す
			loaded.reload();
		} catch (error) {
			showSnackbar(rewardsProblem(error), { isAboveBottomAction: true });
		} finally {
			setIsStarting(false);
		}
	};
	return (
		<RewardsLoaded loaded={loaded} testID="payout-account">
			{(status) => <PayoutAccountView status={status} isStarting={isStarting} onRegister={() => void register()} />}
		</RewardsLoaded>
	);
}
