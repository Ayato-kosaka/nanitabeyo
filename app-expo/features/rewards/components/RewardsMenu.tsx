import { useIsFocused } from "@react-navigation/native";
import React from "react";
import { Section } from "@/components/Section";
import { useRewardsEnabled, useRewardSummary } from "@/features/rewards/hooks/useRewards";
import { useRewardFormat } from "@/features/rewards/lib/format";
import { SettingsMenuItem } from "@/features/settings/components/SettingsMenuItem";
import i18n from "@/lib/i18n";

type Props = {
	/** ログインしている利用者。ログインしていないときは null */
	userId: string | null;
	onOpenSupports: () => void;
	onOpenRewards: () => void;
};

/**
 * #2334 マイページの «店舗を応援する» «投稿の報酬» の 2 行。右端に、いまの状態を出す。
 *
 * 公開していない間は何も描かない。状態を取得できない間は、行だけを出す。
 */
export function RewardsMenu(props: Props) {
	return useRewardsEnabled() ? <Rows {...props} /> : null;
}

function Rows({ userId, onOpenSupports, onOpenRewards }: Props) {
	const summary = useRewardSummary(userId, useIsFocused());
	const format = useRewardFormat();
	const supporting = summary?.supportingStoreCount
		? i18n.t("Profile.menu.supporting", { n: summary.supportingStoreCount })
		: undefined;
	const reward = summary?.confirmedMinor
		? i18n.t("Rewards.confirmedValue", { amount: format.money(summary.confirmedMinor, summary.currency) })
		: summary?.runningPostCount
			? i18n.t("Rewards.runningCount", { n: summary.runningPostCount })
			: undefined;
	return (
		<Section rows divider>
			<SettingsMenuItem
				label={i18n.t("Profile.menu.supportStores")}
				value={supporting}
				onPress={onOpenSupports}
				testID="profile-support"
				accessibilityRole="link"
			/>
			<SettingsMenuItem
				label={i18n.t("Rewards.title")}
				value={reward}
				onPress={onOpenRewards}
				isLast
				testID="profile-rewards"
				accessibilityRole="link"
			/>
		</Section>
	);
}
