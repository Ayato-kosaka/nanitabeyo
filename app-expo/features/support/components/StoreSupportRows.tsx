import type { RewardOffer } from "@shared/contracts/rewards";
import { ChevronRight, HandHeart } from "lucide-react-native";
import React from "react";
import { Pressable, StyleSheet } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { Txt } from "@/features/rewards/components/parts";
import { LeadLine } from "@/features/rewards/components/RewardLine";
import { useRewardFormat } from "@/features/rewards/lib/format";
import { useHaptics } from "@/hooks/useHaptics";
import i18n from "@/lib/i18n";

/** 店舗詳細の、店舗名の下の 1 行。押すと、報酬の仕組みを表示する */
export function StoreRewardLine({ reward, onPress }: { reward: RewardOffer; onPress: () => void }) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { lightImpact } = useHaptics();
	const format = useRewardFormat();
	return (
		<Pressable
			onPress={() => {
				lightImpact();
				onPress();
			}}
			hitSlop={{ top: 6, bottom: 6 }}
			accessibilityRole="button"
			style={({ pressed }) => [styles.line, pressed && styles.pressed]}
			testID="restaurant-reward-line">
			<LeadLine lead={i18n.t("Support.target")} text={format.headline(reward)} style={styles.lineText} />
			<ChevronRight size={16} color={colors.textSecondary} style={styles.chevron} />
		</Pressable>
	);
}

/** 店舗情報の末尾の行。応援の無い店舗だけに出す */
export function StoreSupportRow({ onPress }: { onPress: () => void }) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { lightImpact } = useHaptics();
	return (
		<Pressable
			onPress={() => {
				lightImpact();
				onPress();
			}}
			accessibilityRole="button"
			style={({ pressed }) => [styles.row, pressed && styles.pressed]}
			testID="restaurant-support-row">
			<HandHeart size={20} color={colors.textSecondary} />
			<Txt style={styles.rowText}>{i18n.t("Support.supportStore")}</Txt>
			<ChevronRight size={20} color={colors.textTertiary} />
		</Pressable>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		// web は hitSlop が効かないため、行の高さで押せる範囲を確保し、余白のぶんだけ前後に重ねる
		line: { flexDirection: "row", alignItems: "center", gap: 2, minHeight: 36, marginVertical: -4 },
		lineText: { flex: 1 },
		// web では、隣の文が折り返すと縮む
		chevron: { flexShrink: 0 },
		row: {
			flexDirection: "row",
			alignItems: "center",
			gap: 12,
			minHeight: 52,
			marginTop: 16,
			// 罫線の左右の位置と色を、同じ画面の区画（RestaurantSection）にそろえる
			marginHorizontal: 16,
			borderTopWidth: 1,
			borderBottomWidth: 1,
			borderColor: c.borderMuted,
		},
		rowText: { flex: 1, fontSize: 15, lineHeight: 22 },
		pressed: { opacity: 0.6 },
	});
