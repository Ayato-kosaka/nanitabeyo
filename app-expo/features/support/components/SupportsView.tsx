import type { MySupports, Support } from "@shared/contracts/supports";
import { ChevronRight } from "lucide-react-native";
import React from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { useRewardFormat, type RewardFormat } from "@/features/rewards/lib/format";
import { StoreRow, SupportHow, Txt } from "@/features/support/components/parts";
import { supportPhase } from "@/features/support/lib/period";
import { asApiList } from "@/lib/apiList";
import i18n from "@/lib/i18n";

/** 残り12日 / 集計中 / 分配済み / 全額返金 */
export function supportState(support: Pick<Support, "status" | "endsMs">, format: RewardFormat): string {
	const phase = supportPhase(support);
	return phase === "running" ? format.left(support) : i18n.t(`Support.state_${phase}`);
}

/** 自分が応援した店舗。まだ無い場合は、仕組みだけを示す */
export function SupportsView({ mine, onOpen }: { mine: MySupports; onOpen: (supportId: string) => void }) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const format = useRewardFormat();
	const items = asApiList(mine.items);
	if (items.length === 0) {
		return (
			<View style={styles.empty} testID="supports-empty">
				<Txt style={styles.emptyTitle} accessibilityRole="header">
					{i18n.t("Support.empty")}
				</Txt>
				<SupportHow />
			</View>
		);
	}
	return (
		<FlatList
			data={items}
			keyExtractor={({ id }) => id}
			testID="supports-list"
			ListHeaderComponent={
				<View style={styles.head}>
					<Txt tone="note">{i18n.t("Support.month")}</Txt>
					<Txt tone="large" testID="supports-month">
						{format.money(mine.monthMinor, mine.currency)}
					</Txt>
				</View>
			}
			renderItem={({ item }) => {
				const amount = i18n.t("Support.supported", { amount: format.money(item.amountMinor, item.currency) });
				const lines = [
					i18n.t("Rewards.summary", { total: amount, left: supportState(item, format) }),
					i18n.t("Support.newPosts", { n: item.newPostCount }),
				];
				return (
					<Pressable
						onPress={() => onOpen(item.id)}
						accessibilityRole="link"
						accessibilityLabel={[item.restaurant.name, ...lines].join(" ")}
						style={({ pressed }) => [styles.row, pressed && styles.pressed]}
						testID="support-row">
						<StoreRow photoUrl={item.photoUrl} name={item.restaurant.name}>
							<Txt>{lines[0]}</Txt>
							<Txt tone="note">{lines[1]}</Txt>
						</StoreRow>
						<ChevronRight size={20} color={colors.textTertiary} />
					</Pressable>
				);
			}}
		/>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		empty: { flex: 1, paddingHorizontal: 16, paddingTop: 24, gap: 20 },
		emptyTitle: { fontSize: 17, lineHeight: 24, fontWeight: "700" },
		head: { paddingHorizontal: 16, paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: c.borderMuted },
		row: {
			flexDirection: "row",
			alignItems: "center",
			gap: 8,
			paddingHorizontal: 16,
			paddingVertical: 12,
			borderBottomWidth: 1,
			borderBottomColor: c.borderMuted,
		},
		pressed: { opacity: 0.6 },
	});
