import React, { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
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

	// 登録のページは、ブラウザでは別のタブ、Android では別の画面で開き、閉じるまで待てない。戻ってきた時点で取り直す
	const { data, reload } = loaded;
	useEffect(() => {
		const subscription = AppState.addEventListener("change", (state) => state === "active" && reload());
		return () => subscription.remove();
	}, [reload]);

	// 未登録から登録済みに変わったときだけ知らせる
	const wasUnregistered = useRef(false);
	useEffect(() => {
		if (!data) return;
		if (wasUnregistered.current && data.account) showSnackbar(i18n.t("Rewards.accountRegistered"));
		wasUnregistered.current = !data.account;
	}, [data, showSnackbar]);

	const register = async () => {
		setIsStarting(true);
		try {
			const { url } = await api.startPayoutRegistration();
			await openPayment(url);
			// iOS では、登録のページを閉じた時点で返る
			reload();
		} catch (error) {
			showSnackbar(rewardsProblem(error), { above: "bottomAction" });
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
