import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { MonthBar, PostedStoreSupportsView } from "@/features/rewards/components/PostedStoreSupportsView";
import { RewardsFrame, RewardsLoaded } from "@/features/rewards/components/RewardsFrame";
import { useFocusedLoad } from "@/features/rewards/hooks/useFocusedLoad";
import { useRewardsApi } from "@/features/rewards/hooks/useRewardsApi";
import { currentMonth } from "@/features/rewards/lib/format";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

/** #2280 投稿した店舗への、月ごとの応援 */
export default function PostedStoreSupportsScreen() {
	const { locale } = useLocale();
	return (
		<RewardsFrame
			title={i18n.t("Rewards.supportsTitle")}
			parent={{ pathname: "/[locale]/rewards", params: { locale } }}
			testID="reward-supports-screen">
			{(userId) => <Supports userId={userId} />}
		</RewardsFrame>
	);
}

function Supports({ userId }: { userId: string }) {
	const [month, setMonth] = useState(currentMonth);
	const [oldestMonth, setOldestMonth] = useState<string | null>(null);
	return (
		<View style={styles.screen}>
			<MonthBar month={month} oldestMonth={oldestMonth} latestMonth={currentMonth()} onChange={setMonth} />
			<Month key={month} userId={userId} month={month} onLoaded={setOldestMonth} />
		</View>
	);
}

/** 1 か月分。月を替えると作り直し、前の月の内容を残さない */
function Month(props: { userId: string; month: string; onLoaded: (oldestMonth: string) => void }) {
	const { userId, month, onLoaded } = props;
	const api = useRewardsApi();
	const loaded = useFocusedLoad(`posted-store-supports:${userId}:${month}`, async (signal) => {
		const supports = await api.supports(month, signal);
		onLoaded(supports.oldestMonth);
		return supports;
	});
	return (
		<RewardsLoaded loaded={loaded} testID="reward-supports">
			{(supports) => <PostedStoreSupportsView supports={supports} />}
		</RewardsLoaded>
	);
}

const styles = StyleSheet.create({ screen: { flex: 1 } });
