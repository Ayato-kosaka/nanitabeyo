import { router, useLocalSearchParams } from "expo-router";
import React from "react";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { RewardsFrame, RewardsLoaded } from "@/features/rewards/components/RewardsFrame";
import { SupportPaidView, SupportResultView } from "@/features/support/components/SupportResultView";
import { useSupportsApi } from "@/features/support/hooks/useSupportsApi";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

/**
 * #2280 応援の完了と結果。
 *
 * 支払いのページからは `?paid=1` を付けて戻り、完了を表示する。主要な操作で、同じ画面の結果へ進む。
 */
export default function SupportResultScreen() {
	const { locale } = useLocale();
	const { supportId, paid } = useLocalSearchParams<{ supportId: string; paid?: string }>();
	return (
		<RewardsFrame
			title={i18n.t(paid === "1" ? "Support.title" : "Support.result")}
			parent={{ pathname: "/[locale]/support", params: { locale } }}
			testID="support-result-screen">
			{(userId) => <Result key={supportId} supportId={supportId} userId={userId} isPaid={paid === "1"} />}
		</RewardsFrame>
	);
}

function Result({ supportId, userId, isPaid }: { supportId: string; userId: string; isPaid: boolean }) {
	const { locale } = useLocale();
	const api = useSupportsApi();
	const loaded = useLoad(`support-result:${userId}:${supportId}`, (signal) => api.result(supportId, signal));
	return (
		<RewardsLoaded loaded={loaded} testID="support-result">
			{(result) =>
				isPaid ? (
					<SupportPaidView result={result} onSeeResult={() => router.setParams({ paid: undefined })} />
				) : (
					<SupportResultView
						result={result}
						onOpenStore={() =>
							router.push({
								pathname: "/[locale]/restaurant/[restaurantId]",
								params: { locale, restaurantId: result.restaurant.id },
							})
						}
					/>
				)
			}
		</RewardsLoaded>
	);
}
