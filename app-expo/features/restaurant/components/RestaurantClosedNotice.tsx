import React from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import i18n from "@/lib/i18n";

/** #2194 閉店した店舗の案内。営業時間の位置に出す（来店の可否は、営業時間を見る場所で確かめられるため） */
export function RestaurantClosedNotice() {
	const styles = useThemedStyles(createStyles);
	return (
		<View style={styles.container} testID="restaurant-detail-closed">
			<Text {...localeTextProps(i18n.locale, styles.title)} accessibilityRole="header">
				{i18n.t("Restaurant.detail.closed.title")}
			</Text>
			<Text {...localeTextProps(i18n.locale, styles.description)}>
				{i18n.t("Restaurant.detail.closed.description")}
			</Text>
		</View>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		// 区画の形（罫線・余白）は RestaurantSection と同じ
		container: {
			marginHorizontal: 16,
			paddingVertical: 16,
			gap: 4,
			borderTopWidth: 1,
			borderTopColor: c.borderMuted,
		},
		title: { fontSize: 15, fontWeight: "700", color: c.textPrimaryAlt },
		description: { fontSize: 13, lineHeight: 20, color: c.textSecondary },
	});
