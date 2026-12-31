import type { RewardPayoutList } from "@shared/contracts/rewards";
import React from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { EmptyState } from "@/components/EmptyState";
import { RowDivider } from "@/components/Section";
import { payoutRule } from "@/features/rewards/components/MyPostRewardsView";
import { Txt } from "@/features/rewards/components/parts";
import { useRewardFormat } from "@/features/rewards/lib/format";
import { asApiList } from "@/lib/apiList";
import i18n from "@/lib/i18n";

/** 振込の履歴。日付と状態を左、口座に届いた額と、報酬・手数料の内訳を右に置く。年が変わる所に見出しを付ける */
export function PayoutsView({ payouts }: { payouts: RewardPayoutList }) {
	const format = useRewardFormat();
	const insets = useSafeAreaInsets();
	const items = asApiList(payouts.items);
	return (
		<FlatList
			data={items}
			keyExtractor={({ id }) => id}
			contentContainerStyle={[{ paddingBottom: insets.bottom + 24 }, items.length === 0 && styles.emptyList]}
			ItemSeparatorComponent={RowDivider}
			testID="reward-payouts"
			ListEmptyComponent={
				<EmptyState
					message={i18n.t("Rewards.historyEmpty")}
					description={payoutRule(format.money, payouts.payoutTerms)}
					testID="reward-payouts-empty"
				/>
			}
			renderItem={({ item }) => {
				const status = i18n.t(`Rewards.payout_${item.status}`);
				const amount = format.money(item.amountMinor, item.currency);
				const breakdown = i18n.t("Rewards.payoutDetail", {
					amount: format.money(item.amountMinor + item.feeMinor, item.currency),
					fee: format.money(item.feeMinor, item.currency),
				});
				return (
					<View
						style={styles.row}
						accessible
						accessibilityLabel={[format.fullDate(item.on), status, amount, breakdown].join(" ")}
						testID="reward-payout">
						<View style={styles.text}>
							<Txt>{format.fullDate(item.on)}</Txt>
							<Txt tone="note">{status}</Txt>
						</View>
						<View style={styles.amount}>
							<Txt tone="strong" isEnd>
								{amount}
							</Txt>
							<Txt tone="note" isEnd>
								{breakdown}
							</Txt>
						</View>
					</View>
				);
			}}
		/>
	);
}

const styles = StyleSheet.create({
	emptyList: { flexGrow: 1, justifyContent: "center" },
	row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
	text: { flex: 1, gap: 2 },
	amount: { flexShrink: 1, maxWidth: "60%", gap: 2 },
});
