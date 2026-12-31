import type { MySupports, Support } from "@shared/contracts/supports";
import React from "react";
import { FlatList, ScrollView, StyleSheet } from "react-native";
import { EmptyState } from "@/components/EmptyState";
import { Section } from "@/components/Section";
import { StoreRow, Txt } from "@/features/rewards/components/parts";
import { useRewardFormat, type RewardFormat } from "@/features/rewards/lib/format";
import { SupportHow } from "@/features/support/components/SupportHow";
import { supportPhase } from "@/features/support/lib/period";
import { asApiList } from "@/lib/apiList";
import i18n from "@/lib/i18n";

/** 残り12日 / 集計中 / 分配済み / 全額返金 */
export function supportState(support: Pick<Support, "status" | "endsMs">, format: RewardFormat): string {
	const phase = supportPhase(support);
	if (phase === "running") return format.left(support);
	return phase === "settling" ? i18n.t("Rewards.running") : i18n.t(`Support.state_${phase}`);
}

/** 自分が応援した店舗。まだ無い場合は、仕組みだけを示す */
export function SupportsView({ mine, onOpen }: { mine: MySupports; onOpen: (supportId: string) => void }) {
	const format = useRewardFormat();
	const items = asApiList(mine.items);
	if (items.length === 0) {
		return (
			<ScrollView contentContainerStyle={styles.empty} testID="supports-empty">
				<EmptyState message={i18n.t("Support.empty")} />
				<SupportHow periodDays={mine.periodDays} />
			</ScrollView>
		);
	}
	return (
		<FlatList
			data={items}
			keyExtractor={({ id }) => id}
			testID="supports-list"
			ListHeaderComponent={
				<Section divider>
					<Txt tone="note">{i18n.t("Support.month")}</Txt>
					<Txt tone="large" testID="supports-month">
						{format.money(mine.monthMinor, mine.currency)}
					</Txt>
				</Section>
			}
			renderItem={({ item }) => (
				<StoreRow
					thumbnailUrl={item.thumbnailUrl}
					name={item.restaurant.name}
					lines={[
						format.join(format.support(item.amountMinor, item.currency), supportState(item, format)),
						i18n.t("Support.newPosts", { n: item.newPostCount }),
					]}
					onPress={() => onOpen(item.id)}
					testID="support-row"
				/>
			)}
		/>
	);
}

const styles = StyleSheet.create({
	empty: { flexGrow: 1, justifyContent: "center", paddingHorizontal: 24, paddingVertical: 24, gap: 16 },
});
