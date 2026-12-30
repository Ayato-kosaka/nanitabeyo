import type { PostedStoreSupports } from "@shared/contracts/rewards";
import { ChevronLeft, ChevronRight } from "lucide-react-native";
import React from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { EmptyState } from "@/components/EmptyState";
import { Section } from "@/components/Section";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { PhotoRow, Txt } from "@/features/rewards/components/parts";
import { isRewardOpen, shiftMonth, useRewardFormat } from "@/features/rewards/lib/format";
import { useHaptics } from "@/hooks/useHaptics";
import { asApiList } from "@/lib/apiList";
import i18n from "@/lib/i18n";
import { isRtlLocale } from "@/lib/rtlLocales";

/** 月の切り替え。応援のある最も古い月と、今月の間を動く */
export function MonthBar({
	month,
	oldestMonth,
	latestMonth,
	onChange,
}: {
	month: string;
	/** 読み込むまでは null。前の月へは進めない */
	oldestMonth: string | null;
	latestMonth: string;
	onChange: (month: string) => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { selectionChanged } = useHaptics();
	const format = useRewardFormat();
	const [Back, Forward] = isRtlLocale(i18n.locale) ? [ChevronRight, ChevronLeft] : [ChevronLeft, ChevronRight];
	const button = (offset: -1 | 1, isEnabled: boolean) => {
		const Icon = offset === -1 ? Back : Forward;
		return (
			<Pressable
				onPress={() => {
					selectionChanged();
					onChange(shiftMonth(month, offset));
				}}
				disabled={!isEnabled}
				accessibilityRole="button"
				accessibilityState={{ disabled: !isEnabled }}
				accessibilityLabel={i18n.t(offset === -1 ? "Rewards.previousMonth" : "Rewards.nextMonth")}
				style={({ pressed }) => [styles.monthButton, pressed && styles.pressed]}
				testID={offset === -1 ? "reward-month-previous" : "reward-month-next"}>
				<Icon size={22} color={isEnabled ? colors.textPrimaryAlt : colors.trackMuted} />
			</Pressable>
		);
	};
	return (
		<View style={styles.monthBar}>
			{button(-1, oldestMonth !== null && month > oldestMonth)}
			<Txt tone="strong" testID="reward-month">
				{format.month(month)}
			</Txt>
			{button(1, month < latestMonth)}
		</View>
	);
}

/** 投稿した店舗への応援。店舗ごとの行 */
export function PostedStoreSupportsView({ supports }: { supports: PostedStoreSupports }) {
	const styles = useThemedStyles(createStyles);
	const format = useRewardFormat();
	const insets = useSafeAreaInsets();
	const items = asApiList(supports.items);
	return (
		<FlatList
			data={items}
			keyExtractor={({ restaurantId }) => restaurantId}
			contentContainerStyle={[{ paddingBottom: insets.bottom + 24 }, items.length === 0 && styles.emptyList]}
			testID="reward-supports"
			ListHeaderComponent={
				items.length > 0 ? (
					<Section divider>
						<Txt tone="note">{i18n.t("Rewards.supportsTotal")}</Txt>
						<Txt tone="amount">{format.money(supports.totalMinor, supports.currency)}</Txt>
					</Section>
				) : null
			}
			ListEmptyComponent={<EmptyState message={i18n.t("Rewards.supportsEmpty")} testID="reward-supports-empty" />}
			renderItem={({ item }) => {
				const support = i18n.t("Rewards.supportAmount", {
					amount: format.money(item.supportMinor, supports.currency),
				});
				const left = isRewardOpen(item.reward) ? format.left(item.reward) : i18n.t("Rewards.ended");
				const lines = [i18n.t("Rewards.summary", { total: support, left }), format.split(item.reward)];
				return (
					<View
						accessible
						accessibilityLabel={[item.restaurantName, ...lines].join(" ")}
						style={styles.row}
						testID="reward-support">
						<PhotoRow thumbnailUrl={item.thumbnailUrl} title={item.restaurantName}>
							<Txt>{lines[0]}</Txt>
							<Txt tone="note">{lines[1]}</Txt>
						</PhotoRow>
					</View>
				);
			}}
		/>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		monthBar: {
			flexDirection: "row",
			alignItems: "center",
			justifyContent: "space-between",
			paddingHorizontal: 8,
			borderBottomWidth: 1,
			borderBottomColor: c.borderMuted,
		},
		monthButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
		pressed: { opacity: 0.6 },
		emptyList: { flexGrow: 1, justifyContent: "center" },
		row: { paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: c.borderMuted },
	});
